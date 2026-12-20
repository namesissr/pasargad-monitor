import { query } from '@/lib/db';
import { SWITCH_CAN_RATE_LIMIT, SWITCH_CAN_WRITE } from '@/lib/switches';

/**
 * پیش‌شرط‌های فرمان روی پورت، یک جا برای فرمان تکی و گروهی. ورکر هنگام
 * اجرا همین‌ها را دوباره می‌سنجد، چون بین ثبت و اجرا چیزی ممکن است عوض
 * شده باشد؛ اینجا برای اینکه خطا فوری دیده شود.
 */

export type ActionPort = {
  id: number;
  switch_id: number;
  name: string;
  kind: string;
  speed_mbps: number | null;
  is_protected: boolean;
  is_present: boolean;
  server_id: number | null;
  switch_active: boolean;
  switch_status: string;
  protocol: string;
  if_index: number | null;
  can_write: boolean;
  can_rate_limit: boolean;
};

export async function loadActionPorts(ids: number[]): Promise<ActionPort[]> {
  return query<ActionPort>(
    `SELECT p.id, p.switch_id, p.name, p.kind, p.speed_mbps, p.is_protected, p.is_present, p.if_index, p.server_id,
            w.is_active AS switch_active, w.status AS switch_status, w.protocol,
            ${SWITCH_CAN_WRITE} AS can_write,
            ${SWITCH_CAN_RATE_LIMIT} AS can_rate_limit
       FROM switch_ports p
       JOIN switches w ON w.id = p.switch_id
      WHERE p.id = ANY($1::int[])`,
    [ids],
  );
}

/** پیام خطای فارسی، یا null اگر فرمان مجاز است */
export function portActionError(port: ActionPort, action: string): string | null {
  if (!port.switch_active) return 'سوییچ غیرفعال است';
  if (!port.is_present) return 'این پورت در آخرین خواندن سوییچ نبود';
  if (!['ethernet', 'port-channel'].includes(port.kind)) {
    return 'از پنل فقط روی پورت اترنت و پورت‌چنل فرمان اجرا می‌شود';
  }
  if (!port.can_write) {
    return 'برای این سوییچ اجازه نوشتن تنظیم نشده. در SNMP v2c کامیونیتی نوشتنی، و در v3 «اجازه نوشتن» را در ویرایش سوییچ بدهید.';
  }
  if (port.protocol === 'snmp' && !port.if_index) {
    return 'شماره اینترفیس این پورت هنوز خوانده نشده؛ پس از خواندن بعدی سوییچ دوباره تلاش کنید';
  }
  if (action === 'shutdown' && port.is_protected) {
    return 'این پورت محافظت‌شده است. اگر واقعا باید خاموش شود، اول محافظت را بردارید.';
  }
  return null;
}
