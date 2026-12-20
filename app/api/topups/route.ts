import { query, queryOne } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { nextInvoiceNumber, parseManualPayment, settleInvoice } from '@/lib/invoices';
import { fail, handle, idParam, ok, readJson } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * ترافیک پیش‌خرید سرور اختصاصی.
 *
 * سرور اختصاصی سهمیه ماهانه ندارد. مشترک از همان اول ترافیک می‌خرد و هر
 * وقت تمام شد دوباره می‌خرد. ترافیک خریداری‌شده انقضا ندارد.
 *
 *   موجودی = مجموع خریدها − مصرف از تاریخ شروع شمارش
 *
 * servers.traffic_counted_from تاریخ شروع شمارش است و با اولین خرید هر
 * سرور گذاشته می‌شود. بدون آن، سروری که ماه‌ها پیش از شروع فروش
 * پیش‌خرید کار می‌کرده از روز اول بدهکار به دنیا می‌آمد.
 */

const BALANCE_SQL = `
  SELECT COALESCE((SELECT SUM(gb) FROM traffic_topups WHERE server_id = s.id), 0)::float8
           AS purchased,
         COALESCE((SELECT SUM(d.rx_bytes) FROM server_metrics_daily d
                    WHERE d.server_id = s.id
                      AND s.traffic_counted_from IS NOT NULL
                      AND d.day >= s.traffic_counted_from), 0)::float8 / 1073741824
           + s.traffic_used_before_gb
           AS used,
         s.traffic_used_before_gb::float8 AS used_before,
         to_char(s.traffic_counted_from, 'YYYY-MM-DD') AS counted_from,
         -- قدیمی‌ترین روزی که برایش داده هست، و مجموع کل داده‌ها.
         --
         -- این دو برای مهاجرت لازم‌اند: اگر مصرف گذشته را دستی در جدول
         -- روزانه ثبت کرده باشید، کافی است تاریخ شروع را روی همین روز
         -- بگذارید تا همان مصرف به حساب بیاید. بدون نشان‌دادن این دو،
         -- کاربر باید تاریخ را حدس بزند و نتیجه را نبیند.
         (SELECT to_char(MIN(d.day), 'YYYY-MM-DD') FROM server_metrics_daily d
           WHERE d.server_id = s.id) AS first_data_day,
         COALESCE((SELECT SUM(d.rx_bytes) FROM server_metrics_daily d
                    WHERE d.server_id = s.id), 0)::float8 / 1073741824
           AS all_measured_gb
    FROM servers s WHERE s.id = $1`;

/** موجودی یک سرور؛ برای پاسخ‌ها و برای تصمیم مسلح‌کردن دوباره هشدارها */
async function balanceOf(serverId: number) {
  const r = await queryOne<{
    purchased: number;
    used: number;
    used_before: number;
    counted_from: string | null;
    first_data_day: string | null;
    all_measured_gb: number;
  }>(BALANCE_SQL, [serverId]);
  const purchased = Number(r?.purchased || 0);
  const used = Number(r?.used || 0);
  return {
    purchased,
    used,
    balance: purchased - used,
    usedBefore: Number(r?.used_before || 0),
    countedFrom: r?.counted_from ?? null,
    firstDataDay: r?.first_data_day ?? null,
    allMeasuredGb: Number(r?.all_measured_gb || 0),
  };
}

/**
 * ثبت وضعیت اولیه — برای مشتری‌ای که پیش از پنل ترافیک داشته.
 *
 * دو عدد: مصرف گذشته، و تاریخی که اندازه‌گیری پنل از آن شروع می‌شود.
 * این دو با هم معنی دارند: مصرف گذشته یعنی «تا تاریخ شروع شمارش»، و
 * اندازه‌گیری از همان تاریخ به بعد رویش سوار می‌شود. اگر فقط یکی ثبت
 * شود، یا بخشی از مصرف گم می‌شود یا دو بار شمرده می‌شود.
 */
export async function PUT(req: Request) {
  return handle(async () => {
    await requireUser();
    const body = await readJson<Record<string, unknown>>(req);

    const serverId = Number(body.server_id);
    if (!Number.isInteger(serverId) || serverId <= 0) return fail('سرور را انتخاب کنید', 400);

    const usedBefore = Number(body.used_before_gb);
    if (!Number.isFinite(usedBefore) || usedBefore < 0) {
      return fail('مصرف پیش از پنل نمی‌تواند منفی باشد', 400);
    }
    if (usedBefore > 100_000_000) return fail('مصرف پیش از پنل بیش از حد بزرگ است', 400);

    const countedFrom = String(body.counted_from ?? '').trim();
    if (countedFrom && !/^\d{4}-\d{2}-\d{2}$/.test(countedFrom)) {
      return fail('تاریخ شروع شمارش نامعتبر است', 400);
    }

    const rows = await query<{ id: number }>(
      `UPDATE servers
          SET traffic_used_before_gb = $2,
              traffic_counted_from = COALESCE(NULLIF($3, '')::date, traffic_counted_from)
        WHERE id = $1
        RETURNING id`,
      [serverId, usedBefore, countedFrom],
    );
    if (!rows.length) return fail('سرور پیدا نشد', 404);

    // مصرف عوض شد، پس ممکن است از آستانه گذشته یا برگشته باشد. هشدارهای
    // قبلی پاک می‌شوند تا با وضعیت تازه دوباره سنجیده شوند.
    await query(
      `DELETE FROM customer_notices
        WHERE server_id = $1 AND kind IN ('quota_90', 'quota_100')`,
      [serverId],
    );

    return ok({ ok: true, totals: await balanceOf(serverId) });
  });
}

/** فهرست خریدها؛ با server_id فقط همان سرور */
export async function GET(req: Request) {
  return handle(async () => {
    await requireUser();
    const url = new URL(req.url);

    // بدون server_id یعنی «همه سرورها». با Number ساده، نبودِ پارامتر
    // صفر می‌شد و روی سرور شماره صفر فیلتر می‌کرد — فهرست خالی و جمع
    // صفر، بدون هیچ خطایی.
    const serverId = idParam(url, 'server_id');
    const one = serverId !== null;
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 500);

    const params: unknown[] = [];
    let where = '';
    if (one) {
      params.push(serverId);
      where = `WHERE t.server_id = $${params.length}`;
    }
    params.push(limit);

    const rows = await query(
      `SELECT t.id, t.server_id, t.gb::float8 AS gb,
              t.price_toman::float8 AS price_toman, t.note, t.created_at,
              t.invoice_id, inv.number AS invoice_number,
              s.name AS server_name,
              c.name AS customer_name,
              u.username AS created_by_name
         FROM traffic_topups t
         JOIN servers s ON s.id = t.server_id
         LEFT JOIN customers c ON c.id = s.customer_id
         LEFT JOIN users u ON u.id = t.created_by
         LEFT JOIN invoices inv ON inv.id = t.invoice_id
         ${where}
        ORDER BY t.created_at DESC
        LIMIT $${params.length}`,
      params,
    );

    // برای یک سرور، موجودی واقعی؛ برای نمای کلی فقط مجموع خرید — جمع
    // موجودی چند سرور عدد بی‌معنایی است، چون هر سرور دفتر خودش را دارد.
    const totals = one
      ? await balanceOf(serverId)
      : await queryOne<{ purchased: number }>(
          `SELECT COALESCE(SUM(gb), 0)::float8 AS purchased FROM traffic_topups`,
        );

    return ok({ topups: rows, totals });
  });
}

/**
 * افزودن ترافیک به سرور، از سه راه:
 *
 *   mode = 'topup'           فقط ترافیک؛ مبلغ اختیاری و فقط برای یادداشت
 *   mode = 'invoice_paid'    فروش با پول گرفته‌شده: فاکتور بسته ترافیک
 *                            ساخته و همان لحظه پرداخت‌شده ثبت می‌شود؛
 *                            ترافیک را خود ثبت پرداخت اضافه می‌کند
 *   mode = 'invoice_unpaid'  فاکتور برای مشتری؛ ترافیک وقتی اضافه می‌شود
 *                            که پرداخت شود (آنلاین در پرتال یا دستی)
 *
 * دو حالت فاکتوری از همان مسیر پرداخت درگاه می‌گذرند (settleInvoice)، پس
 * ترافیک دقیقا یک بار اضافه می‌شود و ردیفش به فاکتور وصل است.
 */
export async function POST(req: Request) {
  return handle(async () => {
    const session = await requireUser();
    const body = await readJson<Record<string, unknown>>(req);

    const serverId = Number(body.server_id);
    if (!Number.isInteger(serverId) || serverId <= 0) return fail('سرور را انتخاب کنید', 400);
    const mode = body.mode === 'invoice_paid' || body.mode === 'invoice_unpaid' ? body.mode : 'topup';

    // بسته فروشگاه فقط پیش‌فرض مقدار و قیمت را می‌دهد؛ عدد نهایی همان است که فرستاده شده
    const pkgRaw = Number(body.package_id);
    const pkg =
      Number.isInteger(pkgRaw) && pkgRaw > 0
        ? await queryOne<{ id: number; name: string; gb: number; price_toman: number }>(
            `SELECT id, name, gb::float8 AS gb, price_toman::float8 AS price_toman FROM traffic_packages WHERE id = $1`,
            [pkgRaw],
          )
        : null;
    if (pkgRaw && !pkg) return fail('بسته پیدا نشد', 404);

    const gb = body.gb === undefined || body.gb === '' ? Number(pkg?.gb) : Number(body.gb);
    if (!Number.isFinite(gb) || gb === 0) return fail('مقدار ترافیک را وارد کنید', 400);
    if (Math.abs(gb) > 1_000_000) return fail('مقدار ترافیک بیش از حد بزرگ است', 400);

    const priceIn = body.price_toman === '' || body.price_toman === undefined || body.price_toman === null ? null : Number(body.price_toman);
    const price = priceIn ?? (pkg ? Number(pkg.price_toman) : null);
    if (price !== null && (!Number.isFinite(price) || price < 0)) return fail('مبلغ نامعتبر است', 400);
    const note = String(body.note ?? '').trim().slice(0, 500);

    const server = await queryOne<{ id: number; name: string; customer_id: number | null }>(
      `SELECT id, name, customer_id FROM servers WHERE id = $1`,
      [serverId],
    );
    if (!server) return fail('سرور پیدا نشد', 404);

    if (mode !== 'topup') {
      if (!server.customer_id) return fail('این سرور مشتری ندارد؛ فاکتور فقط برای سرور مشتری صادر می‌شود', 400);
      if (gb < 0) return fail('برای کم کردن ترافیک، «فقط ترافیک» را با مقدار منفی ثبت کنید', 400);
      if (!price || price <= 0) return fail('برای فاکتور، مبلغ لازم است', 400);
      let manual = null;
      if (mode === 'invoice_paid') {
        const pay = parseManualPayment(body, session.uid);
        if (!pay.ok) return fail(pay.error, 400);
        manual = pay;
      }

      const number = await nextInvoiceNumber();
      const title = pkg ? `بسته ترافیک ${pkg.name} — ${server.name}` : `ترافیک ${gb.toLocaleString('fa-IR')} گیگابایت — ${server.name}`;
      const inv = await queryOne<{ id: number; number: string }>(
        `INSERT INTO invoices (number, customer_id, server_id, kind, title, amount_toman, traffic_gb,
                               traffic_package_id, note, created_by)
         VALUES ($1, $2, $3, 'traffic', $4, $5, $6, $7, NULLIF($8, ''), $9)
         RETURNING id, number`,
        [number, server.customer_id, serverId, title, Math.round(price), gb, pkg?.id ?? null, note, session.uid],
      );
      if (!inv) return fail('ساخت فاکتور ناموفق بود', 500);

      if (manual) {
        const result = await settleInvoice(inv.id, { refId: manual.ref, paymentCode: null, cardNumber: null, manual: manual.value });
        if (!result.ok) return fail(result.error || 'ثبت پرداخت ناموفق بود', 400);
      }
      return ok({ ok: true, invoice: inv, totals: await balanceOf(serverId) }, { status: 201 });
    }

    await query(
      `INSERT INTO traffic_topups (server_id, gb, price_toman, note, created_by)
       VALUES ($1, $2, $3, NULLIF($4,''), $5)`,
      [serverId, gb, price, note, session.uid],
    );

    // شروع شمارش مصرف، با اولین خرید. مصرف پیش از این تاریخ به حساب
    // مشتری نوشته نمی‌شود — وگرنه سروری که ماه‌ها کار کرده از همان لحظه
    // خرید، بدهکار می‌شد.
    await query(
      `UPDATE servers SET traffic_counted_from = CURRENT_DATE
        WHERE id = $1 AND traffic_counted_from IS NULL`,
      [serverId],
    );

    // هشدارهای اتمام ترافیک پاک می‌شوند تا دوباره مسلح شوند.
    //
    // بدون این، مشتری‌ای که ترافیکش تمام شده و دوباره خریده، وقتی خرید
    // تازه هم تمام شود هیچ خبری نمی‌گرفت — چون ردیف هشدار از بار قبل
    // باقی مانده بود. سکوت، نه خطا.
    if (gb > 0) await rearmQuota(serverId);

    const totals = await balanceOf(serverId);
    return ok({ ok: true, totals }, { status: 201 });
  });
}

/**
 * ویرایش یک ردیف ترافیک. ردیفی که از پرداخت فاکتور آمده فقط توضیحش
 * عوض می‌شود: مقدار و مبلغش همان است که مشتری پرداخت کرده و فاکتور
 * منبع آن است.
 */
export async function PATCH(req: Request) {
  return handle(async () => {
    await requireUser();
    const body = await readJson<Record<string, unknown>>(req);
    const id = Number(body.id);
    if (!Number.isInteger(id) || id <= 0) return fail('شناسه نامعتبر است', 400);
    const row = await queryOne<{ id: number; server_id: number; invoice_id: number | null; gb: number }>(
      `SELECT id, server_id, invoice_id, gb::float8 AS gb FROM traffic_topups WHERE id = $1`,
      [id],
    );
    if (!row) return fail('ردیف پیدا نشد', 404);

    const note = String(body.note ?? '').trim().slice(0, 500);
    if (row.invoice_id) {
      if ((body.gb !== undefined && Number(body.gb) !== row.gb) || body.price_toman !== undefined) {
        return fail('این ترافیک از پرداخت فاکتور آمده؛ مقدار و مبلغ را در خود فاکتور ببینید. فقط توضیح عوض می‌شود.', 400);
      }
      await query(`UPDATE traffic_topups SET note = NULLIF($2, '') WHERE id = $1`, [id, note]);
      return ok({ ok: true, totals: await balanceOf(row.server_id) });
    }

    const gb = Number(body.gb);
    if (!Number.isFinite(gb) || gb === 0) return fail('مقدار ترافیک را وارد کنید', 400);
    if (Math.abs(gb) > 1_000_000) return fail('مقدار ترافیک بیش از حد بزرگ است', 400);
    const price = body.price_toman === '' || body.price_toman === undefined || body.price_toman === null ? null : Number(body.price_toman);
    if (price !== null && (!Number.isFinite(price) || price < 0)) return fail('مبلغ نامعتبر است', 400);

    await query(
      `UPDATE traffic_topups SET gb = $2, price_toman = $3, note = NULLIF($4, '') WHERE id = $1`,
      [id, gb, price, note],
    );
    // موجودی عوض شد؛ هشدارها با وضعیت تازه دوباره سنجیده می‌شوند
    await rearmQuota(row.server_id);
    return ok({ ok: true, totals: await balanceOf(row.server_id) });
  });
}

async function rearmQuota(serverId: number) {
  await query(
    `DELETE FROM customer_notices
      WHERE server_id = $1 AND kind IN ('quota_90', 'quota_100')`,
    [serverId],
  );
}

export async function DELETE(req: Request) {
  return handle(async () => {
    await requireUser();
    const id = idParam(new URL(req.url), 'id');
    if (id === null) return fail('شناسه نامعتبر است', 400);

    // برای اصلاح اشتباه بهتر است ترافیک منفی ثبت شود تا هر دو ردیف در
    // تاریخچه بمانند؛ ولی حذف هم ممکن است، برای ردیفی که اشتباهی ثبت شده.
    const row = await queryOne<{ server_id: number; invoice_id: number | null }>(
      'SELECT server_id, invoice_id FROM traffic_topups WHERE id = $1',
      [id],
    );
    if (!row) return fail('ردیف پیدا نشد', 404);
    // ترافیکِ فاکتور پرداخت‌شده با پول مشتری آمده؛ حذفش فاکتور و موجودی
    // را از هم جدا می‌کند. اصلاح باید ردپا داشته باشد.
    if (row.invoice_id) {
      return fail('این ترافیک از یک فاکتور پرداخت‌شده آمده و حذف نمی‌شود؛ برای کم کردن، «فقط ترافیک» با مقدار منفی ثبت کنید', 400);
    }
    await query('DELETE FROM traffic_topups WHERE id = $1', [id]);
    return ok({ ok: true, totals: await balanceOf(row.server_id) });
  });
}
