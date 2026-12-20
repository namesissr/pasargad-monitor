'use client';

import { useLoad } from '@/components/useLoad';
import { faNum, timeAgo } from '@/lib/format';
import type { SwitchInfo } from './shared';

interface Discovery {
  ports: number;
  ports_with_mac: number;
  macs: number;
  macs_distinct: number;
  ports_with_neighbor: number;
  arp_here: number;
  arp_all: number;
  macs_with_ip: number;
  macs_with_server_ip: number;
  macs_with_agent: number;
  servers_with_agent_macs: number;
  servers: number;
  linked: number;
  suggested: number;
  discovered_at: string | null;
}

type Tone = 'ok' | 'warn' | 'bad';

/**
 * زنجیره پیشنهاد اتصال، حلقه به حلقه: هر حلقه چقدر داده دارد و اگر خالی
 * است چه باید کرد. جواب «چرا پنل حدس نمی‌زند این پورت مال کدام سرور است».
 */
export function DiscoveryCard({ sw }: { sw: SwitchInfo }) {
  const { data, error } = useLoad<{ discovery: Discovery }>(`/api/switches/${sw.id}/discovery`, 60_000);
  const d = data?.discovery;
  if (error) return <p className="text-xs text-danger">{error}</p>;
  if (!d) return null;

  const snmpCisco = sw.protocol === 'snmp' && sw.vendor === 'cisco';
  const steps: { tone: Tone; title: string; value: string; hint?: string }[] = [
    {
      tone: d.macs ? 'ok' : 'bad',
      title: 'جدول MAC سوییچ',
      value: `${faNum(d.macs)} MAC روی ${faNum(d.ports_with_mac)} پورت`,
      hint: d.macs
        ? undefined
        : snmpCisco
          ? 'سیسکو با SNMP جدول MAC را فقط برای ویلن پیش‌فرض می‌دهد. با NX-API همه ویلن‌ها خوانده می‌شود.'
          : 'جدول MAC خوانده نشد؛ دسترسی کاربر SNMP یا NX-API به آن را بررسی کنید.',
    },
    {
      tone: d.ports_with_neighbor ? 'ok' : 'warn',
      title: 'همسایه LLDP',
      value: `${faNum(d.ports_with_neighbor)} پورت`,
      hint: d.ports_with_neighbor
        ? undefined
        : 'هیچ سروری خودش را معرفی نکرده: روی سرورها apt install lldpd، و روی سوییچ feature lldp.',
    },
    {
      tone: d.servers_with_agent_macs ? (d.macs_with_agent ? 'ok' : 'warn') : 'warn',
      title: 'MAC از ایجنت سرورها',
      value: `${faNum(d.servers_with_agent_macs)} از ${faNum(d.servers)} سرور فرستاده‌اند · ${faNum(d.macs_with_agent)} MAC این سوییچ جور شد`,
      hint: d.servers_with_agent_macs
        ? d.macs_with_agent
          ? undefined
          : 'ایجنت‌ها MAC فرستاده‌اند ولی هیچ‌کدام روی این سوییچ دیده نمی‌شود.'
        : 'ایجنت ۱٫۳ به بعد MAC کارت شبکه را می‌فرستد؛ دستور نصب ایجنت را روی سرورها دوباره اجرا کنید تا به‌روز شود.',
    },
    {
      tone: d.arp_all ? (d.macs_with_ip ? 'ok' : 'warn') : 'warn',
      title: 'جدول ARP',
      value: `${faNum(d.arp_all)} آدرس در سوییچ‌های پنل · ${faNum(d.macs_with_ip)} از ${faNum(d.macs_distinct)} MAC آی‌پی دارد`,
      hint: d.arp_all
        ? undefined
        : 'هیچ سوییچی در پنل جدول ARP ندارد؛ گیت‌وی سرورها بیرون از پنل است. MAC ایجنت همین را جبران می‌کند.',
    },
    {
      tone: d.macs_with_ip ? (d.macs_with_server_ip ? 'ok' : 'warn') : 'ok',
      title: 'آی‌پی در پنل',
      value: `${faNum(d.macs_with_server_ip)} MAC به آی‌پی سروری در پنل رسید`,
      hint:
        d.macs_with_ip && !d.macs_with_server_ip
          ? 'آی‌پی‌هایی که ARP نشان می‌دهد در پنل به سروری وصل نیستند (آی‌پی اصلی سرور یا صفحه آی‌پی‌ها).'
          : undefined,
    },
  ];
  const dot: Record<Tone, string> = { ok: 'bg-ok', warn: 'bg-amber', bad: 'bg-danger' };

  return (
    <section className="card p-4 space-y-3">
      <div className="flex items-center gap-2 flex-wrap">
        <h2 className="text-sm font-bold me-auto">وضعیت کشف و پیشنهاد اتصال</h2>
        <span className="text-[11px] text-muted">
          {faNum(d.linked)} پورت وصل به سرور · {faNum(d.suggested)} پیشنهاد
          {d.discovered_at ? ` · خواندن ${timeAgo(d.discovered_at)}` : ''}
        </span>
      </div>
      <ul className="space-y-2">
        {steps.map((s) => (
          <li key={s.title} className="flex items-start gap-2 text-xs">
            <span className={`mt-1 w-2 h-2 rounded-full shrink-0 ${dot[s.tone]}`} />
            <span className="min-w-0">
              <span className="font-bold">{s.title}:</span> {s.value}
              {s.hint && <span className="block text-muted mt-0.5">{s.hint}</span>}
            </span>
          </li>
        ))}
      </ul>
      <p className="text-[11px] text-muted">
        علت نبود پیشنهاد برای هر پورت، در جدول زیر و در پنجره پورت ← تنظیمات پنل دیده می‌شود.
      </p>
    </section>
  );
}
