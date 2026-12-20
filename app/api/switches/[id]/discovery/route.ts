import { queryOne } from '@/lib/db';
import { requireUser } from '@/lib/auth';
import { fail, handle, ok } from '@/lib/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * وضعیت کشف یک سوییچ: هر حلقه زنجیره پیشنهاد اتصال چقدر داده دارد.
 *
 * پیشنهاد «این پورت مال کدام سرور است» از MAC روی پورت به ARP یا MAC ایجنت،
 * و از آنجا به سرور می‌رسد. وقتی پیشنهادی نمی‌آید، این شمارش‌ها نشان
 * می‌دهند زنجیره کجا پاره است: جدول MAC خوانده نمی‌شود، ARP نیست، آی‌پی‌ها
 * در پنل نیستند، یا ایجنت‌ها هنوز MAC نفرستاده‌اند.
 *
 * فقط وقتی سربرگ همسایه‌ها باز است خوانده می‌شود، نه با هر به‌روزرسانی صفحه.
 */
export async function GET(_req: Request, { params }: { params: { id: string } }) {
  return handle(async () => {
    await requireUser();
    const id = Number(params.id);
    if (!Number.isInteger(id) || id <= 0) return fail('شناسه سوییچ نامعتبر است', 400);

    const row = await queryOne(
      `WITH pm AS (
         SELECT DISTINCT m.mac
           FROM switch_ports p
          CROSS JOIN LATERAL jsonb_to_recordset(COALESCE(p.macs, '[]'::jsonb)) AS m(mac text)
          WHERE p.switch_id = $1 AND p.is_present AND NOT p.is_protected
       ), arp AS (
         SELECT DISTINCT ON (mac) mac, ip FROM switch_arp
          WHERE seen_at > now() - interval '2 days' ORDER BY mac, seen_at DESC
       )
       SELECT
         (SELECT COUNT(*)::int FROM switch_ports
           WHERE switch_id = $1 AND is_present AND kind IN ('ethernet', 'port-channel')) AS ports,
         (SELECT COUNT(*)::int FROM switch_ports
           WHERE switch_id = $1 AND is_present AND COALESCE(mac_count, 0) > 0) AS ports_with_mac,
         (SELECT COALESCE(SUM(mac_count), 0)::int FROM switch_ports
           WHERE switch_id = $1 AND is_present) AS macs,
         (SELECT COUNT(*)::int FROM switch_ports
           WHERE switch_id = $1 AND is_present AND jsonb_array_length(COALESCE(neighbors, '[]'::jsonb)) > 0) AS ports_with_neighbor,
         (SELECT COUNT(*)::int FROM pm) AS macs_distinct,
         (SELECT COUNT(*)::int FROM switch_arp WHERE switch_id = $1) AS arp_here,
         (SELECT COUNT(*)::int FROM arp) AS arp_all,
         (SELECT COUNT(*)::int FROM pm JOIN arp a ON a.mac = pm.mac) AS macs_with_ip,
         (SELECT COUNT(*)::int FROM pm JOIN arp a ON a.mac = pm.mac
           WHERE EXISTS (SELECT 1 FROM servers s WHERE s.is_active AND s.main_ip = a.ip)
              OR EXISTS (SELECT 1 FROM ip_addresses i WHERE i.ip = a.ip AND i.server_id IS NOT NULL)) AS macs_with_server_ip,
         (SELECT COUNT(*)::int FROM pm WHERE EXISTS (SELECT 1 FROM server_macs x WHERE x.mac = pm.mac)) AS macs_with_agent,
         (SELECT COUNT(DISTINCT server_id)::int FROM server_macs
           WHERE seen_at > now() - interval '2 days') AS servers_with_agent_macs,
         (SELECT COUNT(*)::int FROM servers WHERE is_active) AS servers,
         (SELECT COUNT(*)::int FROM switch_ports WHERE switch_id = $1 AND server_id IS NOT NULL) AS linked,
         (SELECT COUNT(*)::int FROM switch_ports
           WHERE switch_id = $1 AND server_id IS NULL AND suggested_server_id IS NOT NULL) AS suggested,
         (SELECT MAX(discovered_at) FROM switch_ports WHERE switch_id = $1) AS discovered_at`,
      [id],
    );
    return ok({ discovery: row });
  });
}
