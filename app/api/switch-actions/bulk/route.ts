import { query } from '@/lib/db';
import { requireAdmin } from '@/lib/auth';
import { fail, handle, ok, readJson } from '@/lib/http';
import { loadActionPorts, portActionError } from '@/lib/switch-actions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * shut / no shut چند پورت با هم.
 *
 * هر پورت جدا سنجیده می‌شود — همان قاعده فرمان تکی — و پورتی که نمی‌شود
 * (محافظت‌شده، mgmt، درخواست باز) کنار می‌رود و دلیلش برمی‌گردد؛ بقیه در صف
 * می‌روند. فقط مدیر، و فقط پورت‌های یک سوییچ.
 *
 * «ماندگار پس از ریبوت» فقط روی آخرین فرمان صف می‌نشیند: ورکر صف را به
 * ترتیب اجرا می‌کند و یک copy running-config startup-config در پایان همه را
 * ذخیره می‌کند، به‌جای یک ذخیره برای هر پورت.
 */
const MAX_PORTS = 64;

export async function POST(req: Request) {
  return handle(async () => {
    const user = await requireAdmin();
    const body = await readJson<Record<string, unknown>>(req);

    const action = body.action === 'shutdown' ? 'shutdown' : body.action === 'no_shutdown' ? 'no_shutdown' : null;
    if (!action) return fail('عملیات گروهی فقط shutdown یا no_shutdown است', 400);
    const raw = Array.isArray(body.port_ids) ? body.port_ids : [];
    const ids = [...new Set(raw.map(Number))].filter((n) => Number.isInteger(n) && n > 0);
    if (!ids.length || ids.length !== raw.length) return fail('فهرست پورت‌ها نامعتبر است', 400);
    if (ids.length > MAX_PORTS) return fail(`حداکثر ${MAX_PORTS} پورت در یک فرمان گروهی`, 400);
    const reason = String(body.reason ?? '').trim().slice(0, 500) || null;

    const ports = await loadActionPorts(ids);
    if (new Set(ports.map((p) => p.switch_id)).size > 1) return fail('پورت‌ها باید از یک سوییچ باشند', 400);
    const byId = new Map(ports.map((p) => [p.id, p]));
    const open = new Set(
      (
        await query<{ port_id: number }>(
          `SELECT port_id FROM switch_actions WHERE port_id = ANY($1::int[]) AND status IN ('pending', 'running')`,
          [ids],
        )
      ).map((r) => r.port_id),
    );

    const skipped: { port_id: number; name: string | null; reason: string }[] = [];
    const go = [];
    for (const id of ids) {
      const p = byId.get(id);
      if (!p) {
        skipped.push({ port_id: id, name: null, reason: 'پورت پیدا نشد' });
        continue;
      }
      const err = portActionError(p, action) ?? (open.has(id) ? 'یک درخواست دیگر برای این پورت در جریان است' : null);
      if (err) skipped.push({ port_id: id, name: p.name, reason: err });
      else go.push(p);
    }
    if (!go.length) return ok({ queued: [], skipped });

    const save = body.save_config === true;
    const rows = go.map((p, i) => ({ switch_id: p.switch_id, port_id: p.id, port_name: p.name, save: save && i === go.length - 1 }));
    const inserted = await query<{ id: number; port_id: number; port_name: string }>(
      `INSERT INTO switch_actions (switch_id, port_id, port_name, action, save_config, reason, requested_by, requested_by_name)
       SELECT r.switch_id, r.port_id, r.port_name, $2, r.save, $3, $4, $5
         FROM jsonb_to_recordset($1::jsonb) AS r(switch_id int, port_id int, port_name text, save boolean)
       ON CONFLICT (port_id) WHERE status IN ('pending', 'running') DO NOTHING
       RETURNING id, port_id, port_name`,
      [JSON.stringify(rows), action, reason, user.uid, user.username],
    );
    const got = new Set(inserted.map((r) => r.port_id));
    for (const p of go) {
      if (!got.has(p.id)) skipped.push({ port_id: p.id, name: p.name, reason: 'یک درخواست دیگر برای این پورت در جریان است' });
    }
    return ok({ queued: inserted.map((r) => ({ id: r.id, port_id: r.port_id, name: r.port_name })), skipped }, { status: 201 });
  });
}
