import { query, queryOne } from '@/lib/db';
import { requireAdmin, requireUser } from '@/lib/auth';
import { fail, handle, idParam, ok, readJson } from '@/lib/http';
import { SWITCH_CAN_BACKUP } from '@/lib/switches';
import { loadActionPorts, portActionError } from '@/lib/switch-actions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * فرمان‌های سوییچ: shut / no shut، توضیح پورت، محدودیت سرعت، و پشتیبان‌گیری
 * دستی از پیکربندی.
 *
 * این مسیر فرمان را اجرا نمی‌کند؛ فقط در صف می‌گذارد و ورکر ظرف چند ثانیه
 * اجرایش می‌کند، سپس وضعیت واقعی پورت را از سوییچ می‌خواند. رابط با
 * GET ?id= نتیجه را دنبال می‌کند.
 *
 * فقط مدیر. همه شرط‌ها اینجا بررسی می‌شوند تا خطا فوری دیده شود، و در
 * ورکر دوباره، چون بین ثبت و اجرا چیزی ممکن است عوض شده باشد.
 */

export async function GET(req: Request) {
  return handle(async () => {
    await requireUser();
    const url = new URL(req.url);
    const id = idParam(url, 'id');
    if (id !== null) {
      const action = await queryOne(
        `SELECT id, switch_id, port_id, port_name, action, value, save_config, reason, status,
                requested_by_name, requested_at, started_at, finished_at, result
           FROM switch_actions WHERE id = $1`,
        [id],
      );
      if (!action) return fail('درخواست پیدا نشد', 404);
      return ok({ action });
    }

    const switchId = idParam(url, 'switch_id');
    if (switchId === null) return fail('شناسه سوییچ نامعتبر است', 400);
    const actions = await query(
      `SELECT id, port_id, port_name, action, value, save_config, reason, status,
              requested_by_name, requested_at, started_at, finished_at, result
         FROM switch_actions WHERE switch_id = $1
        ORDER BY requested_at DESC LIMIT 100`,
      [switchId],
    );
    return ok({ actions });
  });
}

type Action = 'shutdown' | 'no_shutdown' | 'description' | 'rate_limit' | 'backup';
const ACTIONS: Action[] = ['shutdown', 'no_shutdown', 'description', 'rate_limit', 'backup'];

/** همان قاعده worker/nxapi.mjs؛ هر چه به CLI سوییچ می‌رود «;» و خط تازه ندارد */
function cleanDescription(v: unknown, max: number): { ok: true; value: string } | { ok: false; error: string } {
  const s = String(v ?? '').trim();
  if (/[;\r\n\t]/.test(s)) return { ok: false, error: 'توضیح نباید «;» یا خط تازه داشته باشد' };
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(s)) return { ok: false, error: 'توضیح نویسه کنترلی دارد' };
  if (s.length > max) return { ok: false, error: `توضیح حداکثر ${max} نویسه است` };
  return { ok: true, value: s };
}

export async function POST(req: Request) {
  return handle(async () => {
    const user = await requireAdmin();
    const body = await readJson<Record<string, unknown>>(req);

    const action = ACTIONS.find((a) => a === body.action);
    if (!action) return fail('عملیات نامعتبر است', 400);
    const reason = String(body.reason ?? '').trim().slice(0, 500) || null;

    if (action === 'backup') return queueBackup(body, user, reason);

    const portId = Number(body.port_id);
    if (!Number.isInteger(portId) || portId <= 0) return fail('پورت نامعتبر است', 400);

    const [port] = await loadActionPorts([portId]);
    if (!port) return fail('پورت پیدا نشد', 404);
    const portErr = portActionError(port, action);
    if (portErr) return fail(portErr, 400);

    let value: string | null = null;
    if (action === 'description') {
      // ifAlias در SNMP حداکثر ۶۴ نویسه است
      const d = cleanDescription(body.value, port.protocol === 'snmp' ? 64 : 254);
      if (!d.ok) return fail(d.error, 400);
      value = d.value;
    }
    if (action === 'rate_limit') {
      if (!port.can_rate_limit) return fail('محدودیت سرعت فقط برای NX-API، یا Cisco Nexus با SNMP که روش انتقال فایل (SFTP/TFTP) و اجازه نوشتن دارد', 400);
      if (port.is_protected) return fail('پورت محافظت‌شده (آپلینک) محدودیت سرعت نمی‌گیرد', 400);
      const mbps = Number(body.value);
      if (!Number.isInteger(mbps) || mbps < 0 || mbps > 400_000) {
        return fail('سرعت باید عدد صحیح مگابیت بر ثانیه باشد (صفر یعنی برداشتن محدودیت)', 400);
      }
      if (mbps > 0 && port.speed_mbps && mbps >= port.speed_mbps) {
        return fail(`سرعت این پورت ${port.speed_mbps} مگابیت است؛ محدودیت باید کمتر از آن باشد`, 400);
      }
      value = String(mbps);
    }

    try {
      const row = await queryOne<{ id: number }>(
        `INSERT INTO switch_actions (switch_id, port_id, port_name, action, value, save_config, reason,
                                     requested_by, requested_by_name)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [port.switch_id, port.id, port.name, action, value, body.save_config === true, reason, user.uid, user.username],
      );
      return ok({ id: row?.id }, { status: 201 });
    } catch (err) {
      // ایندکس یکتای درخواست باز
      if ((err as { code?: string }).code === '23505') {
        return fail('برای این پورت یک درخواست دیگر در حال اجراست', 409);
      }
      throw err;
    }
  });
}

/** پشتیبان‌گیری دستی از پیکربندی؛ در سطح سوییچ، نه پورت */
async function queueBackup(body: Record<string, unknown>, user: { uid: number; username: string }, reason: string | null) {
  const switchId = Number(body.switch_id);
  if (!Number.isInteger(switchId) || switchId <= 0) return fail('سوییچ نامعتبر است', 400);
  const sw = await queryOne<{ is_active: boolean; can_backup: boolean }>(
    `SELECT w.is_active, ${SWITCH_CAN_BACKUP} AS can_backup FROM switches w WHERE w.id = $1`,
    [switchId],
  );
  if (!sw) return fail('سوییچ پیدا نشد', 404);
  if (!sw.is_active) return fail('سوییچ غیرفعال است', 400);
  if (!sw.can_backup) return fail('پشتیبان پیکربندی فقط برای NX-API، یا سیسکو با SNMP که روش انتقال فایل (SFTP/TFTP) و اجازه نوشتن دارد', 400);
  try {
    const row = await queryOne<{ id: number }>(
      `INSERT INTO switch_actions (switch_id, action, reason, requested_by, requested_by_name)
       VALUES ($1, 'backup', $2, $3, $4) RETURNING id`,
      [switchId, reason, user.uid, user.username],
    );
    return ok({ id: row?.id }, { status: 201 });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') return fail('پشتیبان‌گیری این سوییچ همین حالا در جریان است', 409);
    throw err;
  }
}
