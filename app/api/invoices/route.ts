import { query, queryOne } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { fail, handle, idParam, ok, readJson } from '@/lib/http';
import { nextInvoiceNumber, parseManualPayment, settleInvoice, verifyAndSettle } from '@/lib/invoices';
import { invoiceDetail } from '@/lib/invoice-detail';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * مدیریت فاکتور از پنل.
 *
 * ادمین می‌تواند فاکتور دستی صادر کند (مثلاً بابت خدمتی خارج از تمدید)،
 * فاکتور را لغو کند، یا پرداخت نقدی/کارت‌به‌کارت را دستی ثبت کند.
 *
 * ثبت دستی پرداخت از همان settleInvoice می‌گذرد که تمدید سرور و
 * اطلاع‌رسانی را انجام می‌دهد — وگرنه پرداخت دستی سرویس را تمدید
 * نمی‌کرد و کسی هم متوجه نمی‌شد.
 */

export async function GET(req: Request) {
  return handle(async () => {
    await requireUser();
    const url = new URL(req.url);

    const status = url.searchParams.get('status') || '';
    const customerId = idParam(url, 'customer_id');
    const serverFilter = idParam(url, 'server_id');
    const kind = url.searchParams.get('kind') || '';
    const q = (url.searchParams.get('q') || '').trim();

    // یک فاکتور مشخص: همه جزئیات، همان چیزی که پرتال هم می‌بیند به‌علاوه
    // ردپای پرداخت و یادداشت داخلی
    const invoiceId = idParam(url, 'id');
    if (invoiceId !== null) {
      const detail = await invoiceDetail(invoiceId);
      if (!detail) return fail('فاکتور پیدا نشد', 404);
      return ok(detail);
    }

    const params: unknown[] = [];
    const where: string[] = [];

    if (['unpaid', 'paid', 'canceled'].includes(status)) {
      params.push(status);
      where.push(`i.status = $${params.length}`);
    }
    if (serverFilter !== null) {
      params.push(serverFilter);
      where.push(`i.server_id = $${params.length}`);
    }
    if (customerId !== null) {
      params.push(customerId);
      where.push(`i.customer_id = $${params.length}`);
    }
    if (['renewal', 'traffic', 'manual', 'order'].includes(kind)) {
      params.push(kind);
      where.push(`i.kind = $${params.length}`);
    }
    // جستجو روی شماره فاکتور، نام مشتری، نام سرور و شناسه پیگیری.
    // شناسه پیگیری عمدا هست: وقتی مشتری زنگ می‌زند و می‌گوید «پول کم
    // شد»، تنها چیزی که دستش است همان شناسه است.
    if (q) {
      params.push(`%${q}%`);
      const n = params.length;
      where.push(
        `(i.number ILIKE $${n} OR c.name ILIKE $${n} OR s.name ILIKE $${n} OR i.payment_ref ILIKE $${n})`,
      );
    }

    const rows = await query(
      `SELECT i.id, i.number, i.title, i.kind, i.status,
              i.amount_toman::float8 AS amount_toman,
              i.period_from, i.period_to, i.due_at, i.paid_at, i.created_at,
              i.payment_ref, i.card_number, i.gateway, i.note,
              i.payment_error, i.last_attempt_at, i.traffic_gb::float8 AS traffic_gb,
              c.id AS customer_id, c.name AS customer_name,
              s.id AS server_id, s.name AS server_name
         FROM invoices i
         JOIN customers c ON c.id = i.customer_id
         LEFT JOIN servers s ON s.id = i.server_id
         ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY i.created_at DESC
        LIMIT 300`,
      params,
    );

    // جمع‌ها همیشه روی کل فاکتورهاست، نه روی فیلتر جاری. عمدی است:
    // این دو عدد وضعیت کسب‌وکارند، نه خلاصه جدولِ زیرشان. اگر با فیلتر
    // عوض می‌شدند، «در انتظار پرداخت» با فیلتر «پرداخت‌شده» صفر
    // می‌شد — عددی درست که معنی غلط می‌دهد.
    const totals = await queryOne<{
      unpaid: number;
      paid_month: number;
      unpaid_count: number;
      paid_total: number;
      overdue_count: number;
    }>(
      `SELECT COALESCE(SUM(amount_toman) FILTER (WHERE status = 'unpaid'), 0)::float8 AS unpaid,
              COALESCE(SUM(amount_toman) FILTER (
                WHERE status = 'paid' AND paid_at >= date_trunc('month', now())
              ), 0)::float8 AS paid_month,
              COALESCE(SUM(amount_toman) FILTER (WHERE status = 'paid'), 0)::float8 AS paid_total,
              COUNT(*) FILTER (WHERE status = 'unpaid')::int AS unpaid_count,
              COUNT(*) FILTER (
                WHERE status = 'unpaid' AND due_at IS NOT NULL AND due_at < CURRENT_DATE
              )::int AS overdue_count
         FROM invoices`,
    );

    return ok({ invoices: rows, totals });
  });
}

/** فاکتور دستی */
export async function POST(req: Request) {
  return handle(async () => {
    const session = await requireUser();
    const body = await readJson<Record<string, unknown>>(req);

    const customerId = Number(body.customer_id);
    if (!Number.isInteger(customerId) || customerId <= 0) {
      return fail('مشتری را انتخاب کنید', 400);
    }

    const amount = Math.round(Number(body.amount_toman));
    if (!Number.isFinite(amount) || amount <= 0) return fail('مبلغ را وارد کنید', 400);
    if (amount > 10_000_000_000) return fail('مبلغ بیش از حد بزرگ است', 400);

    const title = String(body.title ?? '').trim();
    if (!title) return fail('عنوان فاکتور را وارد کنید', 400);

    const serverIdRaw = Number(body.server_id);
    const serverId = Number.isInteger(serverIdRaw) && serverIdRaw > 0 ? serverIdRaw : null;

    // سرور باید مال همان مشتری باشد، وگرنه فاکتور به سرور کس دیگری
    // وصل می‌شود و تمدید اشتباهی انجام می‌شود
    if (serverId !== null) {
      const owned = await queryOne<{ id: number }>(
        `SELECT id FROM servers WHERE id = $1 AND customer_id = $2`,
        [serverId, customerId],
      );
      if (!owned) return fail('این سرور به آن مشتری تعلق ندارد', 400);
    }

    // فاکتور ترافیک: پرداختش (آنلاین یا دستی) ترافیک را به سرور اضافه می‌کند
    const kind = body.kind === 'traffic' ? 'traffic' : 'manual';
    let gb: number | null = null;
    if (kind === 'traffic') {
      if (serverId === null) return fail('فاکتور ترافیک باید به سرور وصل باشد', 400);
      gb = Number(body.traffic_gb);
      if (!Number.isFinite(gb) || gb <= 0 || gb > 1_000_000) return fail('مقدار ترافیک نامعتبر است', 400);
    }

    // «پرداخت‌شده»: پول بیرون از درگاه گرفته شده و همین حالا ثبت می‌شود
    const pay = body.paid === true ? parseManualPayment(body, session.uid) : null;
    if (pay && !pay.ok) return fail(pay.error, 400);

    const number = await nextInvoiceNumber();
    const row = await queryOne<{ id: number; number: string }>(
      `INSERT INTO invoices
         (number, customer_id, server_id, kind, title, amount_toman, due_at, note, created_by, traffic_gb)
       VALUES ($1, $2, $3, $9, $4, $5, NULLIF($6,'')::date, NULLIF($7,''), $8, $10)
       RETURNING id, number`,
      [
        number,
        customerId,
        serverId,
        title,
        amount,
        String(body.due_at ?? ''),
        String(body.note ?? '').trim(),
        session.uid,
        kind,
        gb,
      ],
    );

    if (row && pay?.ok) {
      const result = await settleInvoice(row.id, { refId: pay.ref, paymentCode: null, cardNumber: null, manual: pay.value });
      if (!result.ok) return fail(result.error || 'فاکتور ساخته شد ولی ثبت پرداخت ناموفق بود', 400);
    }

    return ok({ id: row?.id, number: row?.number }, { status: 201 });
  });
}

/**
 * لغو فاکتور، ویرایش، یا ثبت دستی پرداخت.
 *
 *   action = 'edit'       فاکتور پرداخت‌نشده: عنوان، مبلغ، سررسید، توضیح و
 *                         مقدار ترافیک. فاکتور پرداخت‌شده یا لغوشده فقط
 *                         توضیحش عوض می‌شود — مبلغ پرداخت‌شده سند است.
 *   action = 'mark_paid'  پول بیرون از درگاه رسیده: روش، روز پرداخت، شماره
 *                         پیگیری و توضیح، و اینکه به مشتری خبر برود یا نه.
 */
export async function PATCH(req: Request) {
  return handle(async () => {
    const session = await requireUser();
    const body = await readJson<Record<string, unknown>>(req);

    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return fail('شناسه فاکتور نامعتبر است', 400);

    if (body.action === 'cancel') {
      const rows = await query<{ id: number }>(
        `UPDATE invoices SET status = 'canceled', updated_at = now()
          WHERE id = $1 AND status = 'unpaid'
          RETURNING id`,
        [id],
      );
      if (!rows.length) return fail('فقط فاکتور پرداخت‌نشده لغو می‌شود', 400);
      return ok({ ok: true });
    }

    if (body.action === 'edit') {
      const inv = await queryOne<{ status: string; kind: string }>(`SELECT status, kind FROM invoices WHERE id = $1`, [id]);
      if (!inv) return fail('فاکتور پیدا نشد', 404);
      const note = String(body.note ?? '').trim().slice(0, 2000);
      if (inv.status !== 'unpaid') {
        await query(`UPDATE invoices SET note = NULLIF($2, ''), updated_at = now() WHERE id = $1`, [id, note]);
        return ok({ ok: true, noteOnly: true });
      }
      const title = String(body.title ?? '').trim().slice(0, 300);
      if (!title) return fail('عنوان فاکتور را وارد کنید', 400);
      const amount = Math.round(Number(body.amount_toman));
      if (!Number.isFinite(amount) || amount <= 0) return fail('مبلغ را وارد کنید', 400);
      if (amount > 10_000_000_000) return fail('مبلغ بیش از حد بزرگ است', 400);
      const due = String(body.due_at ?? '').trim();
      if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) return fail('تاریخ سررسید نامعتبر است', 400);
      let gb: number | null = null;
      if (inv.kind === 'traffic') {
        gb = Number(body.traffic_gb);
        if (!Number.isFinite(gb) || gb <= 0 || gb > 1_000_000) return fail('مقدار ترافیک نامعتبر است', 400);
      }
      await query(
        `UPDATE invoices
            SET title = $2, amount_toman = $3, due_at = NULLIF($4, '')::date, note = NULLIF($5, ''),
                traffic_gb = COALESCE($6, traffic_gb), updated_at = now()
          WHERE id = $1 AND status = 'unpaid'`,
        [id, title, amount, due, note, gb],
      );
      return ok({ ok: true });
    }

    if (body.action === 'mark_paid') {
      // از همان مسیر پرداخت درگاه می‌گذرد: تمدید سرور، افزودن ترافیک و
      // اطلاع‌رسانی هم انجام می‌شود، نه فقط عوض‌کردن یک ستون.
      const pay = parseManualPayment(body, session.uid);
      if (!pay.ok) return fail(pay.error, 400);
      const result = await settleInvoice(id, {
        refId: pay.ref,
        paymentCode: null,
        cardNumber: null,
        manual: pay.value,
      });
      if (!result.ok) return fail(result.error || 'ثبت پرداخت ناموفق بود', 400);
      return ok(result);
    }

    if (body.action === 'retry_verify') {
      // تأیید دوباره با همان شناسه پرداختی که درگاه قبلا برگردانده.
      //
      // برای فاکتوری است که پولش کم شده ولی تأیید شکست خورده. بدون
      // این، تنها راه پرداخت مجدد مشتری بود — یعنی دو بار پول دادن
      // بابت یک سرویس.
      const inv = await queryOne<{
        payment_ref: string | null;
        payment_code: string | null;
        card_number: string | null;
        callback_raw: string | null;
        status: string;
      }>(
        `SELECT payment_ref, payment_code, card_number, callback_raw, status
           FROM invoices WHERE id = $1`,
        [id],
      );
      if (!inv) return fail('فاکتور پیدا نشد', 404);
      if (inv.status === 'paid') return ok({ ok: true, alreadyPaid: true });

      let refId = inv.payment_ref;
      let paymentCode = inv.payment_code;
      let cardNumber = inv.card_number;

      // فاکتورهای قدیمی شناسه را فقط داخل callback_raw دارند
      if (!refId && inv.callback_raw) {
        try {
          const parsed = JSON.parse(inv.callback_raw) as { params?: Record<string, string> };
          const p = parsed.params ?? {};
          refId = p.refid || p.refId || p.paymentRefId || null;
          paymentCode = paymentCode || p.code || p.paymentCode || null;
          cardNumber = cardNumber || p.cardnumber || p.cardNumber || null;
        } catch {
          // پارامترهای ذخیره‌شده جیسون معتبر نبودند؛ چیزی از دست نمی‌رود
        }
      }

      if (!refId) {
        return fail('شناسه پرداختی از درگاه ثبت نشده؛ تأیید دوباره ممکن نیست', 400);
      }

      const result = await verifyAndSettle(id, { refId, paymentCode, cardNumber });
      if (!result.ok) return fail(result.error || 'تأیید دوباره ناموفق بود', 502);
      return ok(result);
    }

    return fail('عملیات نامعتبر است', 400);
  });
}
