'use client';

import Link from 'next/link';
import { useParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { useLoad, LoadState } from '@/components/useLoad';
import { Chart, UsageBar } from '@/components/Chart';
import { Field, IpBadge, Modal, Mono, Notice, StatCard, StatusBadge } from '@/components/ui';
import { InstallInstructions } from '@/components/InstallInstructions';
import { DIRECTION_LABEL, type BillingDirection } from '@/lib/billing';
import { TopupForm } from '@/components/TopupForm';
import { InvoiceEditModal, MarkPaidModal, type InvoiceLite } from '@/components/InvoiceDialogs';
import { INVOICE_KIND, INVOICE_STATUS } from '@/components/InvoiceDoc';
import { SwitchPortsCard } from '@/components/SwitchPortsCard';
import { api, ApiError } from '@/lib/api';
import {
  faFloat,
  faNum,
  formatBps,
  formatBytes,
  formatFromGb,
  formatJalaliDay,
  formatDuration,
  formatJalaliTime,
  formatMbps,
  formatPercent,
  formatTB,
  formatToman,
  timeAgo,
  INCIDENT_KIND_LABEL,
} from '@/lib/format';

interface Detail {
  server: {
    id: number;
    name: string;
    hostname: string | null;
    main_ip: string;
    ssh_port: number;
    provider: string | null;
    location: string | null;
    os: string | null;
    cpu_model: string | null;
    cpu_cores: number | null;
    ram_total_bytes: number | null;
    disk_total_bytes: number | null;
    port_mbps: number | null;
    traffic_quota_gb: number | null;
    renewal_price_toman: number | null;
    renewal_months: number | null;
    traffic_counted_from: string | null;
    traffic_used_before_gb: number;
    traffic_purchased_gb: number;
    traffic_used_gb: number;
    traffic_balance_gb: number;
    monthly_cost: number | null;
    customer: string | null;
    agent_token: string;
    agent_version: string | null;
    net_iface: string | null;
    datacenter_id: number | null;
    datacenter_name: string | null;
    price_per_tb: number | null;
    price_per_ip: number | null;
    included_tb: number | null;
    included_ips: number | null;
    status: string;
    last_seen_at: string | null;
    is_active: boolean;
    is_monitor: boolean;
    customer_id: number | null;
    customer_name: string | null;
    renews_at: string | null;
    renew_notice_days: number;
    notes: string | null;
    cpu_percent: number | null;
    ram_used_bytes: number | null;
    disk_used_bytes: number | null;
    swap_used_bytes: number | null;
    swap_total_bytes: number | null;
    load1: number | null;
    load5: number | null;
    load15: number | null;
    rx_bps: number | null;
    tx_bps: number | null;
    uptime_sec: number | null;
    process_count: number | null;
    tcp_conn_count: number | null;
    metric_ts: string | null;
  };
  billing: {
    rates: {
      price_per_tb: number;
      price_per_ip: number;
      included_tb: number;
      included_ips: number;
      billing_direction: BillingDirection;
      tb_base: number;
      overridden: string[];
    };
    cost: {
      used_tb: number;
      included_tb: number;
      billable_tb: number;
      traffic_cost: number;
      ip_count: number;
      billable_ips: number;
      ip_cost: number;
      rent: number;
      total: number;
      quota_percent: number | null;
    };
  } | null;
  traffic: {
    today: { rx: number; tx: number };
    month: { rx: number; tx: number; label: string };
    year: { rx: number; tx: number; label: string };
  };
  uptime30: number | null;
  uptimeDays: number;
  ips: {
    id: number;
    ip: string;
    version: number;
    status: string;
    ptr: string | null;
    customer: string | null;
    is_monitored: boolean;
    ping_ok: boolean | null;
    ping_ms: number | null;
    last_ping_at: string | null;
  }[];
  incidents: {
    id: number;
    kind: string;
    severity: string;
    message: string;
    started_at: string;
    resolved_at: string | null;
    ack_at: string | null;
  }[];
}

interface Points {
  points: Record<string, unknown>[];
  source: string;
}

const RANGES = [
  { key: '1h', label: '۱ ساعت' },
  { key: '6h', label: '۶ ساعت' },
  { key: '24h', label: '۲۴ ساعت' },
  { key: '7d', label: '۷ روز' },
  { key: '30d', label: '۳۰ روز' },
  { key: '90d', label: '۳ ماه' },
  { key: '1y', label: '۱ سال' },
];

export default function ServerDetailPage() {
  const params = useParams<{ id: string }>();
  const id = params?.id;
  const [range, setRange] = useState('6h');
  const [editing, setEditing] = useState(false);
  const [showAgent, setShowAgent] = useState(false);
  // فروش ترافیک فاکتور می‌سازد و پرداخت فاکتور ترافیک اضافه می‌کند؛ هر
  // تغییری در یکی، دیگری را هم تازه می‌کند
  const [billTick, setBillTick] = useState(0);

  const detail = useLoad<Detail>(id ? `/api/servers/${id}` : null, 10_000);
  const metrics = useLoad<Points>(id ? `/api/servers/${id}/metrics?range=${range}` : null, 30_000);
  const dcs = useLoad<{ datacenters: { id: number; name: string }[] }>('/api/datacenters');

  // خطای بارگذاری دوره‌ای نباید صفحه سرور را خالی کند
  if (!detail.data) {
    return (
      <LoadState loading={detail.loading} error={detail.error} onRetry={detail.reload}>
        {null}
      </LoadState>
    );
  }

  const d = detail.data;
  const s = d.server;
  const ramPct = s.ram_used_bytes && s.ram_total_bytes ? (s.ram_used_bytes / s.ram_total_bytes) * 100 : 0;
  const diskPct = s.disk_used_bytes && s.disk_total_bytes ? (s.disk_used_bytes / s.disk_total_bytes) * 100 : 0;
  const quotaBytes = Number(s.traffic_quota_gb ?? 0) * Math.pow(1024, 3);
  // ترافیک پیش‌خرید مشتری. اگر خریدی هست، نوار مصرف همین را نشان می‌دهد
  // نه سهمیه ماهانه — سرور اختصاصی سهمیه ماهانه ندارد.
  const purchasedGb = Number(s.traffic_purchased_gb ?? 0);
  const points = metrics.data?.points ?? [];
  const isLongRange = ['7d', '30d', '90d', '1y'].includes(range);

  // اوج هر جهت در بازه نمایش‌داده‌شده، و مقیاس مشترک دو نمودار
  const peakOf = (key: string) =>
    points.reduce((m, pt) => Math.max(m, Number(pt[key]) || 0), 0);
  const peakRx = peakOf('rx_bps');
  const peakTx = peakOf('tx_bps');
  const speedScale = Math.max(peakRx, peakTx) * 1.15 || 1;
  const volumeScale = Math.max(peakOf('rx_bytes'), peakOf('tx_bytes')) * 1.15 || 1;

  // کدام جهت پول دارد، طبق قرارداد دیتاسنتر
  const dir = d.billing?.rates.billing_direction;
  const monthRx = Number(d.traffic.month.rx);
  const monthTx = Number(d.traffic.month.tx);
  const rxBilled = dir === 'in' || dir === 'total' || (dir === 'max' && monthRx >= monthTx);
  const txBilled = dir === 'out' || dir === 'total' || (dir === 'max' && monthTx > monthRx);

  /**
   * حجمی که واقعاً پول دارد، طبق قرارداد دیتاسنتر.
   * بدون دیتاسنتر به مجموع دو جهت برمی‌گردد — همان رفتار قبلی.
   */
  const billableOf = (rx: number | string, tx: number | string) => {
    const r = Number(rx) || 0;
    const t = Number(tx) || 0;
    if (dir === 'in') return r;
    if (dir === 'out') return t;
    if (dir === 'max') return Math.max(r, t);
    return r + t;
  };

  // نوار سهمیه هم همان جهتی را می‌شمارد که دیتاسنتر حساب می‌کند
  const monthBytes = billableOf(d.traffic.month.rx, d.traffic.month.tx);

  // رشته زمان از سرور در منطقه زمانی گزارش آمده و از Date عبور نمی‌کند،
  // پس منطقه زمانی مرورگر بازدیدکننده روی برچسب اثر ندارد
  const timeLabel = (t: string) => {
    if (!t) return '';
    if (t.length <= 10) return formatJalaliDay(t);  // YYYY-MM-DD
    return faNum(t.slice(11, 16));                  // HH:MM
  };

  return (
    <div className="space-y-5">
      {/* سرتیتر */}
      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <Link href="/servers" className="text-muted hover:text-cyan text-sm">
              سرورها
            </Link>
            <span className="text-muted">/</span>
            <h1 className="text-lg font-bold">{s.name}</h1>
            <StatusBadge status={s.status} />
            {!s.is_active && <span className="badge bg-line text-muted">بایگانی‌شده</span>}
          </div>
          <p className="text-xs text-muted mt-1">
            <Mono>{s.main_ip}</Mono>
            {s.hostname && <> · {s.hostname}</>}
            {s.datacenter_name && <> · {s.datacenter_name}</>}
            {s.location && <> · {s.location}</>}
            {s.os && <> · {s.os}</>}
          </p>
        </div>
        <div className="flex gap-2">
          <button type="button" className="btn-ghost" onClick={() => setShowAgent(true)}>
            نصب ایجنت
          </button>
          <button type="button" className="btn-primary" onClick={() => setEditing(true)}>
            ویرایش
          </button>
        </div>
      </div>

      {detail.error && (
        <div className="border border-danger/30 bg-danger/10 text-danger rounded-lg px-3 py-2 text-xs flex items-center justify-between gap-3">
          <span>آخرین به‌روزرسانی ناموفق بود: {detail.error}</span>
          <button type="button" onClick={detail.reload} className="underline shrink-0">تلاش دوباره</button>
        </div>
      )}

      {s.status !== 'up' && (
        <Notice type="error">
          این سرور {s.status === 'down' ? 'قطع است' : 'وضعیت نامشخصی دارد'}. آخرین گزارش ایجنت:{' '}
          {formatJalaliTime(s.last_seen_at)} ({timeAgo(s.last_seen_at)})
        </Notice>
      )}

      {/* کارت‌های وضعیت */}
      <div className="grid grid-cols-2 lg:grid-cols-4 xl:grid-cols-6 gap-3">
        <StatCard
          title="پردازنده"
          value={formatPercent(s.cpu_percent, 1)}
          sub={`${faNum(s.cpu_cores ?? 0)} هسته · بار ${faNum((s.load1 ?? 0).toFixed(2))}`}
          tone={(s.cpu_percent ?? 0) > 90 ? 'danger' : (s.cpu_percent ?? 0) > 75 ? 'warn' : 'default'}
        />
        <StatCard
          title="حافظه"
          value={formatPercent(ramPct, 1)}
          sub={`${formatBytes(s.ram_used_bytes)} از ${formatBytes(s.ram_total_bytes)}`}
          tone={ramPct > 90 ? 'danger' : ramPct > 75 ? 'warn' : 'default'}
        />
        <StatCard
          title="دیسک"
          value={formatPercent(diskPct, 1)}
          sub={`${formatBytes(s.disk_used_bytes)} از ${formatBytes(s.disk_total_bytes)}`}
          tone={diskPct > 90 ? 'danger' : diskPct > 75 ? 'warn' : 'default'}
        />
        <StatCard
          title="دانلود لحظه‌ای"
          value={formatMbps(s.rx_bps)}
          sub={`آپلود: ${formatMbps(s.tx_bps)}`}
          tone="cyan"
        />
        <StatCard title="آپ‌تایم" value={formatDuration(s.uptime_sec)} sub={`از زمان آخرین راه‌اندازی`} />
        <StatCard
          title="در دسترس بودن ۳۰ روز"
          value={d.uptime30 === null ? '—' : formatPercent(d.uptime30, 2)}
          sub={`بر پایه ${faNum(d.uptimeDays)} روز داده`}
          tone={d.uptime30 !== null && d.uptime30 < 99 ? 'warn' : 'ok'}
        />
      </div>

      {/* مصرف ترافیک */}
      <section className="card p-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 className="text-sm font-bold">مصرف ترافیک</h2>
          <span className="text-[11px] text-muted">
            عدد بزرگ: {d.billing ? DIRECTION_LABEL[d.billing.rates.billing_direction] : 'مجموع دو جهت'}
          </span>
        </div>
        <div className="grid sm:grid-cols-3 gap-4 mb-4">
          {[
            { label: 'امروز', v: d.traffic.today },
            { label: d.traffic.month.label, v: d.traffic.month },
            { label: d.traffic.year.label, v: d.traffic.year },
          ].map((row) => (
            <div key={row.label} className="bg-panel2 rounded-lg p-3">
              <p className="text-[11px] text-muted mb-1.5">{row.label}</p>
              <p className="text-lg font-bold">{formatTB(billableOf(row.v.rx, row.v.tx))}</p>
              <p className="text-[11px] text-muted mt-1">
                <span className="text-cyan">↓</span> {formatBytes(row.v.rx)} ·{' '}
                <span className="text-amber">↑</span> {formatBytes(row.v.tx)}
              </p>
            </div>
          ))}
        </div>

        {purchasedGb > 0 ? (
          <UsageBar
            percent={(Number(s.traffic_used_gb) / purchasedGb) * 100}
            label="ترافیک پیش‌خرید"
            right={`${formatFromGb(Math.max(0, Number(s.traffic_balance_gb)))} باقی‌مانده از ${formatFromGb(purchasedGb)}`}
          />
        ) : quotaBytes > 0 ? (
          <UsageBar
            percent={(monthBytes / quotaBytes) * 100}
            label={`سهمیه ${d.traffic.month.label}`}
            right={`${formatTB(monthBytes, 2)} از ${formatTB(quotaBytes, 2)}`}
          />
        ) : (
          <p className="text-[11px] text-muted">
            برای این سرور نه ترافیک پیش‌خرید ثبت شده نه سهمیه ماهانه — نامحدود در نظر گرفته می‌شود.
          </p>
        )}
      </section>

      {/* حسابداری */}
      {d.billing && (
        <section className="card p-4">
          <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
            <h2 className="text-sm font-bold">هزینه {d.traffic.month.label}</h2>
            <Link href={`/billing?datacenter_id=${s.datacenter_id ?? 'all'}`} className="text-xs text-muted hover:text-cyan">
              حسابداری کامل ←
            </Link>
          </div>

          {!s.datacenter_id ? (
            <Notice type="info">
              این سرور به دیتاسنتری وصل نیست، پس هزینه ترافیک و آی‌پی برایش محاسبه نمی‌شود.
              از دکمه «ویرایش» دیتاسنترش را مشخص کنید.
            </Notice>
          ) : (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-3">
                <div className="bg-panel2 rounded-lg p-3">
                  <p className="text-[11px] text-muted mb-1">هزینه ترافیک</p>
                  <p className="text-base font-bold">{formatToman(d.billing.cost.traffic_cost)}</p>
                  <p className="text-[10px] text-muted mt-1">
                    {faFloat(d.billing.cost.billable_tb, 3)} از {faFloat(d.billing.cost.used_tb, 3)} ترابایت
                  </p>
                </div>
                <div className="bg-panel2 rounded-lg p-3">
                  <p className="text-[11px] text-muted mb-1">هزینه آی‌پی</p>
                  <p className="text-base font-bold">{formatToman(d.billing.cost.ip_cost)}</p>
                  <p className="text-[10px] text-muted mt-1">
                    {faNum(d.billing.cost.billable_ips)} از {faNum(d.billing.cost.ip_count)} آی‌پی پولی است
                  </p>
                </div>
                <div className="bg-panel2 rounded-lg p-3">
                  <p className="text-[11px] text-muted mb-1">اجاره ماهانه</p>
                  <p className="text-base font-bold">{formatToman(d.billing.cost.rent)}</p>
                </div>
                <div className="bg-panel2 rounded-lg p-3 border border-cyan/25">
                  <p className="text-[11px] text-muted mb-1">جمع ماه</p>
                  <p className="text-base font-bold text-cyan">{formatToman(d.billing.cost.total)}</p>
                </div>
              </div>

              {d.billing.cost.included_tb > 0 && (
                <UsageBar
                  percent={d.billing.cost.quota_percent ?? 0}
                  label="سهمیه رایگان دیتاسنتر"
                  right={`${faFloat(d.billing.cost.used_tb, 2)} از ${faFloat(d.billing.cost.included_tb, 2)} ترابایت`}
                />
              )}

              <p className="text-[11px] text-muted/70 mt-3">
                مبنای صورتحساب: {DIRECTION_LABEL[d.billing.rates.billing_direction]} ·
                ترابایت با مبنای {faNum(d.billing.rates.tb_base)} ·
                هر ترابایت {formatToman(d.billing.rates.price_per_tb)} ·
                هر آی‌پی {formatToman(d.billing.rates.price_per_ip)}
                {d.billing.rates.overridden.length > 0 && (
                  <span className="text-amber"> · قیمت اختصاصی این سرور: {d.billing.rates.overridden.join('، ')}</span>
                )}
              </p>
            </>
          )}
        </section>
      )}

      {/* نمودارها */}
      <section className="space-y-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {RANGES.map((r) => (
            <button
              key={r.key}
              type="button"
              onClick={() => setRange(r.key)}
              className={`px-2.5 py-1 rounded-md text-xs border transition-colors ${
                range === r.key ? 'bg-cyan/10 text-cyan border-cyan/30' : 'border-line text-muted hover:text-white'
              }`}
            >
              {r.label}
            </button>
          ))}
          {metrics.loading && <span className="text-[11px] text-muted">در حال بارگذاری…</span>}
          {metrics.error && <span className="text-[11px] text-danger">{metrics.error}</span>}
        </div>

        <div className="grid lg:grid-cols-2 gap-3">
          <div className="card p-4">
            <h3 className="text-sm font-bold mb-2">پردازنده و حافظه</h3>
            <Chart
              points={points}
              height={200}
              series={[
                { key: 'cpu', label: 'پردازنده', color: '#3ED6C5', percent: true },
                { key: 'ram_pct', label: 'حافظه', color: '#F2B44C', percent: true },
              ]}
              format={(v) => `${faNum(v.toFixed(0))}٪`}
              formatTime={timeLabel}
            />
          </div>

          <div className="card p-4">
            <h3 className="text-sm font-bold mb-2">دیسک و بار سیستم</h3>
            <Chart
              points={points}
              height={180}
              fill={false}
              series={[
                { key: 'disk_pct', label: 'دیسک (درصد)', color: '#F2555A', percent: true },
              ]}
              format={(v) => `${faNum(v.toFixed(0))}٪`}
              formatTime={timeLabel}
            />
          </div>
        </div>
      </section>

      {/* تفکیک دانلود و آپلود */}
      <section className="card p-4">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 className="text-sm font-bold">
            تفکیک دانلود و آپلود
            <Link href={`/traffic?server_id=${s.id}`} className="ms-3 text-[11px] font-normal text-muted hover:text-cyan">
              لاگ تاریخ‌دار ←
            </Link>
          </h2>
          <span className="text-[11px] text-muted">
            بازه {RANGES.find((r) => r.key === range)?.label}
            {d.billing && <> · مبنای صورتحساب: {DIRECTION_LABEL[d.billing.rates.billing_direction]}</>}
          </span>
        </div>

        <div className="grid sm:grid-cols-2 gap-3 mb-4">
          <TrafficSide
            title="دانلود — دریافتی"
            color="#3ED6C5"
            now={s.rx_bps}
            peak={peakRx}
            today={d.traffic.today.rx}
            month={monthRx}
            monthLabel={d.traffic.month.label}
            billed={rxBilled}
          />
          <TrafficSide
            title="آپلود — ارسالی"
            color="#F2B44C"
            now={s.tx_bps}
            peak={peakTx}
            today={d.traffic.today.tx}
            month={monthTx}
            monthLabel={d.traffic.month.label}
            billed={txBilled}
          />
        </div>

        <div className="space-y-3">
          <div>
            <p className="text-[11px] text-muted mb-1">سرعت دانلود</p>
            <Chart
              points={points}
              height={150}
              maxValue={speedScale}
              series={[{ key: 'rx_bps', label: 'دریافتی', color: '#3ED6C5' }]}
              format={(v) => formatBps(v, 0)}
              formatTime={timeLabel}
            />
          </div>
          <div>
            <p className="text-[11px] text-muted mb-1">سرعت آپلود</p>
            <Chart
              points={points}
              height={150}
              maxValue={speedScale}
              series={[{ key: 'tx_bps', label: 'ارسالی', color: '#F2B44C' }]}
              format={(v) => formatBps(v, 0)}
              formatTime={timeLabel}
            />
          </div>
        </div>

        {isLongRange && (
          <div className="mt-4 pt-4 border-t border-line/60 space-y-3">
            <p className="text-xs font-bold">حجم هر بازه</p>
            <div>
              <p className="text-[11px] text-muted mb-1">دانلود</p>
              <Chart
                points={points}
                height={130}
                maxValue={volumeScale}
                series={[{ key: 'rx_bytes', label: 'دریافتی', color: '#3ED6C5' }]}
                format={(v) => formatBytes(v, 0)}
                formatTime={timeLabel}
              />
            </div>
            <div>
              <p className="text-[11px] text-muted mb-1">آپلود</p>
              <Chart
                points={points}
                height={130}
                maxValue={volumeScale}
                series={[{ key: 'tx_bytes', label: 'ارسالی', color: '#F2B44C' }]}
                format={(v) => formatBytes(v, 0)}
                formatTime={timeLabel}
              />
            </div>
          </div>
        )}

        <p className="text-[11px] text-muted/70 mt-3">
          دو نمودار عمداً روی یک مقیاس‌اند تا نسبت دانلود به آپلود درست دیده شود. اگر هرکدام
          مقیاس خودش را داشت، آپلود کوچک هم‌اندازه دانلود بزرگ به نظر می‌رسید.
        </p>
      </section>

      <SwitchPortsCard serverId={s.id} />

      {/* مشخصات و آی‌پی‌ها */}
      <div className="grid lg:grid-cols-3 gap-3">
        <section className="card p-4">
          <h2 className="text-sm font-bold mb-3">مشخصات</h2>
          <dl className="text-xs space-y-2">
            {[
              ['پردازنده', s.cpu_model ? `${s.cpu_model} (${faNum(s.cpu_cores ?? 0)} هسته)` : '—'],
              ['حافظه', formatBytes(s.ram_total_bytes)],
              ['دیسک', formatBytes(s.disk_total_bytes)],
              ['سواپ', s.swap_total_bytes ? `${formatBytes(s.swap_used_bytes)} از ${formatBytes(s.swap_total_bytes)}` : '—'],
              ['ظرفیت پورت', s.port_mbps ? `${faNum(s.port_mbps)} مگابیت` : '—'],
              ['پردازه‌ها', s.process_count ? faNum(s.process_count) : '—'],
              ['اتصال‌های TCP', s.tcp_conn_count ? faNum(s.tcp_conn_count) : '—'],
              ['هزینه ماهانه', formatToman(s.monthly_cost)],
              ['دیتاسنتر', s.datacenter_name || 'وصل نشده'],
              ['مشتری', s.customer || '—'],
              ['نسخه ایجنت', s.agent_version || 'نصب نشده'],
              ['رابط شمرده‌شده', s.net_iface || '—'],
              ['آخرین گزارش', s.metric_ts ? timeAgo(s.metric_ts) : 'هرگز'],
            ].map(([k, v]) => (
              <div key={k as string} className="flex justify-between gap-3">
                <dt className="text-muted shrink-0">{k}</dt>
                <dd className="text-end truncate">{v}</dd>
              </div>
            ))}
          </dl>
          {s.notes && <p className="text-xs text-muted mt-3 pt-3 border-t border-line/60">{s.notes}</p>}
        </section>

        <ServerTopups
          serverId={s.id}
          tick={billTick}
          onChange={() => {
            detail.reload();
            setBillTick((t) => t + 1);
          }}
        />
        {s.customer_id && (
          <ServerInvoices
            serverId={s.id}
            tick={billTick}
            onChange={() => {
              detail.reload();
              setBillTick((t) => t + 1);
            }}
          />
        )}

        <section className="card lg:col-span-2 overflow-hidden">
          <div className="px-4 py-3 border-b border-line flex items-center justify-between">
            <h2 className="text-sm font-bold">آی‌پی‌های این سرور ({faNum(d.ips.length)})</h2>
            <Link href={`/ips?server_id=${s.id}`} className="text-xs text-muted hover:text-cyan">
              مدیریت ←
            </Link>
          </div>
          {d.ips.length === 0 ? (
            <p className="p-6 text-center text-xs text-muted">آی‌پی‌ای به این سرور تخصیص نیافته است.</p>
          ) : (
            <div className="table-wrap">
              <table className="tbl sm:min-w-[520px]">
                <thead>
                  <tr>
                    <th>آی‌پی</th>
                    <th>وضعیت</th>
                    <th>رکورد معکوس</th>
                    <th>پینگ</th>
                  </tr>
                </thead>
                <tbody>
                  {d.ips.map((ip) => (
                    <tr key={ip.id}>
                      <td><Mono>{ip.ip}</Mono></td>
                      <td><IpBadge status={ip.status} /></td>
                      <td className="text-xs text-muted truncate max-w-[200px]">{ip.ptr || '—'}</td>
                      <td className="text-xs">
                        {!ip.is_monitored ? (
                          <span className="text-muted">پایش نمی‌شود</span>
                        ) : ip.ping_ok === null ? (
                          <span className="text-muted">—</span>
                        ) : ip.ping_ok ? (
                          <span className="text-ok">{faNum((ip.ping_ms ?? 0).toFixed(0))} م‌ث</span>
                        ) : (
                          <span className="text-danger">بی‌پاسخ</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>

      {/* رویدادها */}
      <section className="card overflow-hidden">
        <div className="px-4 py-3 border-b border-line flex items-center justify-between">
          <h2 className="text-sm font-bold">رویدادهای اخیر</h2>
          <Link href={`/incidents?server_id=${s.id}`} className="text-xs text-muted hover:text-cyan">
            همه ←
          </Link>
        </div>
        {d.incidents.length === 0 ? (
          <p className="p-6 text-center text-xs text-muted">رویدادی برای این سرور ثبت نشده است.</p>
        ) : (
          <ul className="divide-y divide-line/60">
            {d.incidents.map((inc) => (
              <li key={inc.id} className="px-4 py-2.5 flex items-center gap-3 text-sm">
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${inc.resolved_at ? 'bg-muted' : 'bg-danger'}`} />
                <span className="text-xs text-muted w-28 shrink-0 truncate">
                  {INCIDENT_KIND_LABEL[inc.kind] ?? inc.kind}
                </span>
                <span className="flex-1 truncate text-xs">{inc.message}</span>
                <span className="text-[11px] text-muted shrink-0">
                  {inc.resolved_at ? 'برطرف شد' : 'باز'} · {timeAgo(inc.started_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <EditServerModal
        open={editing}
        server={s}
        datacenters={dcs.data?.datacenters ?? []}
        onClose={() => setEditing(false)}
        onDone={detail.reload}
      />

      <Modal open={showAgent} title="نصب ایجنت روی این سرور" onClose={() => setShowAgent(false)} wide>
        <AgentPanel serverId={s.id} token={s.agent_token} onRotated={detail.reload} />
      </Modal>
    </div>
  );
}

/** خلاصه یک جهت ترافیک: سرعت لحظه‌ای، اوج بازه، و حجم امروز و ماه */
function TrafficSide({
  title,
  color,
  now,
  peak,
  today,
  month,
  monthLabel,
  billed,
}: {
  title: string;
  color: string;
  now: number | null;
  peak: number;
  today: number;
  month: number;
  monthLabel: string;
  billed: boolean;
}) {
  return (
    <div className="bg-panel2 rounded-lg p-3.5">
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="flex items-center gap-2 text-xs font-bold">
          <span className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ background: color }} />
          {title}
        </span>
        {billed && <span className="badge bg-cyan/15 text-cyan shrink-0">محاسبه می‌شود</span>}
      </div>

      <p className="text-xl font-bold" style={{ color }}>
        {formatMbps(now)}
      </p>

      <dl className="text-[11px] mt-2.5 space-y-1">
        <div className="flex justify-between gap-2">
          <dt className="text-muted">اوج بازه</dt>
          <dd>{formatBps(peak, 1)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted">حجم امروز</dt>
          <dd>{formatBytes(today)}</dd>
        </div>
        <div className="flex justify-between gap-2">
          <dt className="text-muted">حجم {monthLabel}</dt>
          <dd>{formatTB(month, 2)}</dd>
        </div>
      </dl>
    </div>
  );
}

/** بخش ایجنت با امکان ساخت توکن تازه */
function AgentPanel({ serverId, token, onRotated }: { serverId: number; token: string; onRotated: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function rotate() {
    if (!confirm('با ساخت توکن تازه، ایجنت فعلی دیگر نمی‌تواند گزارش بفرستد و باید دوباره نصب شود. ادامه می‌دهید؟')) {
      return;
    }
    setErr(null);
    setBusy(true);
    try {
      await api.post(`/api/servers/${serverId}?action=rotate-token`);
      onRotated();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ساخت توکن تازه انجام نشد');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <InstallInstructions token={token} serverId={serverId} />
      {err && <Notice type="error">{err}</Notice>}
      <div className="border-t border-line pt-4">
        <button type="button" className="btn-danger text-xs" onClick={rotate} disabled={busy}>
          {busy ? 'در حال ساخت…' : 'ساخت توکن تازه'}
        </button>
      </div>
    </div>
  );
}

/** فرم ویرایش سرور */
function EditServerModal({
  open,
  server,
  datacenters,
  onClose,
  onDone,
}: {
  open: boolean;
  server: Detail['server'];
  datacenters: { id: number; name: string }[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [form, setForm] = useState({
    name: server.name,
    main_ip: server.main_ip,
    hostname: server.hostname ?? '',
    ssh_port: String(server.ssh_port ?? 22),
    datacenter_id: server.datacenter_id ? String(server.datacenter_id) : '',
    location: server.location ?? '',
    // خالی یعنی «از دیتاسنتر ارث ببر» — با صفر فرق دارد
    price_per_tb: server.price_per_tb === null ? '' : String(server.price_per_tb),
    price_per_ip: server.price_per_ip === null ? '' : String(server.price_per_ip),
    included_tb: server.included_tb === null ? '' : String(server.included_tb),
    included_ips: server.included_ips === null ? '' : String(server.included_ips),
    customer: server.customer ?? '',
    port_mbps: String(server.port_mbps ?? 1000),
    traffic_quota_gb: String(server.traffic_quota_gb ?? 0),
    renewal_price_toman: String(server.renewal_price_toman ?? 0),
    renewal_months: String(server.renewal_months ?? 1),
    monthly_cost: String(server.monthly_cost ?? 0),
    notes: server.notes ?? '',
    status: server.status,
    is_monitor: server.is_monitor ? 'true' : 'false',
    customer_id: server.customer_id ? String(server.customer_id) : '',
    // تاریخ به شکل «سال-ماه-روز» میلادی نگه داشته می‌شود چون ورودی
    // تاریخ مرورگر همین را می‌خواهد؛ نمایشش در پرتال شمسی است.
    renews_at: server.renews_at ? String(server.renews_at).slice(0, 10) : '',
    renew_notice_days: String(server.renew_notice_days ?? 3),
  });
  const customers = useLoad<{ customers: { id: number; name: string }[] }>('/api/customers');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr(null);
    setBusy(true);
    try {
      await api.patch(`/api/servers/${server.id}`, {
        ...form,
        is_monitor: form.is_monitor === 'true',
        customer_id: form.customer_id ? Number(form.customer_id) : null,
        renews_at: form.renews_at || null,
        renew_notice_days: Number(form.renew_notice_days) || 0,
        datacenter_id: form.datacenter_id ? Number(form.datacenter_id) : null,
        ssh_port: Number(form.ssh_port) || 22,
        port_mbps: Number(form.port_mbps) || 1000,
        traffic_quota_gb: Number(form.traffic_quota_gb) || 0,
        renewal_price_toman: Number(form.renewal_price_toman) || 0,
        renewal_months: Number(form.renewal_months) || 1,
        monthly_cost: Number(form.monthly_cost) || 0,
        // رشته خالی به null تبدیل می‌شود تا دوباره از دیتاسنتر ارث ببرد
        price_per_tb: form.price_per_tb === '' ? null : Number(form.price_per_tb),
        price_per_ip: form.price_per_ip === '' ? null : Number(form.price_per_ip),
        included_tb: form.included_tb === '' ? null : Number(form.included_tb),
        included_ips: form.included_ips === '' ? null : Number(form.included_ips),
      });
      onDone();
      onClose();
    } catch (e2) {
      setErr(e2 instanceof ApiError ? e2.message : 'ذخیره تغییرات انجام نشد');
    } finally {
      setBusy(false);
    }
  }

  async function archive() {
    if (!confirm('این سرور بایگانی شود؟ داده‌های تاریخی می‌مانند و فقط از فهرست فعال خارج می‌شود.')) return;
    try {
      await api.del(`/api/servers/${server.id}`);
      window.location.href = '/servers';
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'بایگانی انجام نشد');
    }
  }

  return (
    <Modal open={open} title={`ویرایش ${server.name}`} onClose={onClose} wide>
      <form onSubmit={submit} className="space-y-4">
        <div className="grid sm:grid-cols-2 gap-4">
          <Field label="نام سرور"><input className="input" value={form.name} onChange={set('name')} /></Field>
          <Field label="آی‌پی اصلی"><input className="input ltr" value={form.main_ip} onChange={set('main_ip')} /></Field>
          <Field label="نام میزبان"><input className="input ltr" value={form.hostname} onChange={set('hostname')} /></Field>
          <Field label="پورت SSH"><input className="input ltr" value={form.ssh_port} onChange={set('ssh_port')} /></Field>
          <Field label="دیتاسنتر" hint="قیمت ترافیک و آی‌پی از اینجا ارث می‌رسد">
            <select className="input" value={form.datacenter_id} onChange={set('datacenter_id')}>
              <option value="">وصل نشده</option>
              {datacenters.map((d) => (
                <option key={d.id} value={d.id}>{d.name}</option>
              ))}
            </select>
          </Field>
          <Field label="موقعیت"><input className="input" value={form.location} onChange={set('location')} /></Field>
          <Field label="مشتری"><input className="input" value={form.customer} onChange={set('customer')} /></Field>
          <Field label="ظرفیت پورت (مگابیت)"><input className="input ltr" value={form.port_mbps} onChange={set('port_mbps')} /></Field>
          <Field
            label="سهمیه ترافیک ماهانه (گیگابایت)"
            hint="فقط برای سرورهای خودمان؛ سرور اختصاصی مشتری با ترافیک پیش‌خرید کار می‌کند. صفر یعنی نامحدود"
          >
            <input className="input ltr" value={form.traffic_quota_gb} onChange={set('traffic_quota_gb')} />
          </Field>
          <Field label="هزینه ماهانه (تومان)" hint="هزینه ما، نه قیمت مشتری">
            <input className="input ltr" value={form.monthly_cost} onChange={set('monthly_cost')} />
          </Field>
          <Field
            label="قیمت تمدید مشتری (تومان)"
            hint="مبلغ فاکتور تمدید. صفر یعنی فاکتور خودکار صادر نشود."
          >
            <input
              className="input ltr"
              value={form.renewal_price_toman}
              onChange={set('renewal_price_toman')}
            />
          </Field>
          <Field label="طول دوره تمدید (ماه)" hint="یک، سه، شش یا دوازده">
            <input
              className="input ltr"
              value={form.renewal_months}
              onChange={set('renewal_months')}
            />
          </Field>
          <Field label="وضعیت" hint="حالت تعمیرات هشدار قطعی نمی‌فرستد">
            <select className="input" value={form.status} onChange={set('status')}>
              <option value="up">در دسترس</option>
              <option value="down">قطع</option>
              <option value="unknown">نامشخص</option>
              <option value="maintenance">تعمیرات</option>
            </select>
          </Field>
          <Field
            label="مشتری"
            hint="مشتری فقط سرورهای تخصیص‌یافته به خودش را در پرتال می‌بیند"
          >
            <select
              className="input"
              value={form.customer_id}
              onChange={(e) => setForm((f) => ({ ...f, customer_id: e.target.value }))}
            >
              <option value="">— بدون مشتری —</option>
              {(customers.data?.customers ?? []).map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </Field>
          <Field label="موعد تمدید" hint="خالی یعنی هشدار تمدید فرستاده نشود">
            <input className="input ltr" type="date" value={form.renews_at} onChange={set('renews_at')} />
          </Field>
          <Field label="هشدار چند روز قبل" hint="صفر یعنی فقط روز موعد">
            <input className="input ltr" value={form.renew_notice_days} onChange={set('renew_notice_days')} />
          </Field>
          <Field
            label="نوع سرور"
            hint="سرور پایش موجودی فروش نیست و در گزارش مصرف و نمای زنده نمی‌آید. لنگرها خودکار تشخیص داده می‌شوند؛ این برای دیدبان‌هاست."
          >
            <select className="input" value={form.is_monitor} onChange={set('is_monitor')}>
              <option value="false">سرور اختصاصی</option>
              <option value="true">سرور پایش</option>
            </select>
          </Field>
        </div>

        <div className="border-t border-line pt-4">
          <h3 className="text-sm font-bold mb-1">قیمت اختصاصی این سرور</h3>
          <p className="text-[11px] text-muted mb-3">
            خالی بگذارید تا از دیتاسنتر ارث ببرد. فقط وقتی پر کنید که قرارداد این سرور با بقیه فرق دارد —
            صفر یعنی «رایگان»، نه «تعیین‌نشده».
          </p>
          <div className="grid sm:grid-cols-2 gap-4">
            <Field label="هزینه هر ترابایت (تومان)">
              <input className="input ltr" value={form.price_per_tb} onChange={set('price_per_tb')} placeholder="ارث از دیتاسنتر" />
            </Field>
            <Field label="هزینه ماهانه هر آی‌پی (تومان)">
              <input className="input ltr" value={form.price_per_ip} onChange={set('price_per_ip')} placeholder="ارث از دیتاسنتر" />
            </Field>
            <Field label="ترافیک رایگان (ترابایت)">
              <input className="input ltr" value={form.included_tb} onChange={set('included_tb')} placeholder="ارث از دیتاسنتر" />
            </Field>
            <Field label="آی‌پی رایگان">
              <input className="input ltr" value={form.included_ips} onChange={set('included_ips')} placeholder="ارث از دیتاسنتر" />
            </Field>
          </div>
        </div>

        <Field label="یادداشت">
          <textarea className="input h-20 resize-none" value={form.notes} onChange={set('notes')} />
        </Field>

        {err && <Notice type="error">{err}</Notice>}

        <div className="flex gap-2 justify-between">
          <button type="button" className="btn-danger" onClick={archive}>
            بایگانی سرور
          </button>
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
            <button type="submit" className="btn-primary" disabled={busy}>
              {busy ? 'در حال ذخیره…' : 'ذخیره'}
            </button>
          </div>
        </div>
      </form>
    </Modal>
  );
}


/**
 * شارژ ترافیک این سرور.
 *
 * روی همان صفحه‌ای است که مصرف دیده می‌شود — وقتی سهمیه تمام شده، همان
 * جا باید بشود شارژ کرد، نه اینکه کاربر جای دیگری را بگردد.
 */
function ServerTopups({ serverId, tick, onChange }: { serverId: number; tick: number; onChange: () => void }) {
  const { data, loading, error, reload } = useLoad<{
    topups: TopupRow[];
    totals: {
      purchased: number;
      used: number;
      balance: number;
      usedBefore: number;
      countedFrom: string | null;
      firstDataDay: string | null;
      allMeasuredGb: number;
    } | null;
  }>(`/api/topups?server_id=${serverId}&limit=20`);
  const [adding, setAdding] = useState(false);
  const [opening, setOpening] = useState(false);
  const [editing, setEditing] = useState<TopupRow | null>(null);
  useEffect(() => {
    if (tick) reload();
  }, [tick, reload]);

  return (
    <section className="card overflow-hidden">
      <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold">ترافیک پیش‌خرید</h2>
          {data && (
            <p className="text-[11px] text-muted mt-0.5">
              {formatFromGb(data.totals?.purchased ?? 0)} خرید ·{' '}
              {formatFromGb(data.totals?.used ?? 0)} مصرف ·{' '}
              <span className={(data.totals?.balance ?? 0) <= 0 ? 'text-danger' : 'text-ok'}>
                {formatFromGb(Math.max(0, data.totals?.balance ?? 0))} باقی‌مانده
              </span>
              {(data.totals?.usedBefore ?? 0) > 0 && (
                <span> · شامل {formatFromGb(data.totals?.usedBefore ?? 0)} پیش از پنل</span>
              )}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            className="text-xs text-muted hover:text-cyan"
            onClick={() => setOpening(true)}
          >
            وضعیت اولیه
          </button>
          <button type="button" className="text-xs text-cyan hover:underline" onClick={() => setAdding(true)}>
            + افزودن / فروش
          </button>
        </div>
      </div>

      <div className="p-4">
        {loading || error || !data ? (
          <LoadState loading={loading} error={error} onRetry={reload}>{null}</LoadState>
        ) : !data.topups.length ? (
          <p className="text-xs text-muted">هنوز ترافیکی خریداری نشده.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {data.topups.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-2 group">
                <span className={`whitespace-nowrap ${t.gb < 0 ? 'text-danger' : 'text-ok'}`}>
                  {t.gb > 0 ? '+' : ''}
                  {formatFromGb(t.gb)}
                </span>
                <span className="text-muted truncate flex-1 mx-2" title={t.note || undefined}>
                  {t.invoice_id && (
                    <>
                      <Link href={`/invoices/${t.invoice_id}`} className="text-cyan hover:underline">
                        <bdi>{t.invoice_number}</bdi>
                      </Link>{' '}
                    </>
                  )}
                  {t.note || ''}
                  {t.price_toman ? ` · ${Math.round(t.price_toman).toLocaleString('fa-IR')} ت` : ''}
                </span>
                <span className="text-muted whitespace-nowrap">{formatJalaliDay(t.created_at)}</span>
                <button
                  type="button"
                  className="text-muted hover:text-cyan"
                  title="ویرایش"
                  aria-label="ویرایش"
                  onClick={() => setEditing(t)}
                >
                  ✎
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {adding && (
        <TopupForm
          serverId={serverId}
          onClose={() => setAdding(false)}
          onDone={() => {
            setAdding(false);
            reload();
            // موجودی سرور عوض شده، پس نوار مصرف هم باید تازه شود
            onChange();
          }}
        />
      )}

      {editing && (
        <TopupEditModal
          topup={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            reload();
            onChange();
          }}
        />
      )}

      {opening && (
        <OpeningUsageForm
          serverId={serverId}
          usedBefore={data?.totals?.usedBefore ?? 0}
          countedFrom={data?.totals?.countedFrom ?? null}
          firstDataDay={data?.totals?.firstDataDay ?? null}
          allMeasuredGb={data?.totals?.allMeasuredGb ?? 0}
          onClose={() => setOpening(false)}
          onDone={() => {
            setOpening(false);
            reload();
            onChange();
          }}
        />
      )}
    </section>
  );
}


type TopupRow = {
  id: number;
  gb: number;
  price_toman: number | null;
  note: string | null;
  created_at: string;
  invoice_id: number | null;
  invoice_number: string | null;
  created_by_name: string | null;
};

/**
 * ویرایش یا حذف یک ردیف ترافیک.
 *
 * ردیفی که از فاکتور پرداخت‌شده آمده فقط یادداشتش عوض می‌شود: مقدارش
 * همان است که مشتری پولش را داده، و تغییرش فاکتور و موجودی را از هم جدا
 * می‌کند. برای اصلاح، ردیف منفی ثبت می‌شود تا ردپا بماند.
 */
function TopupEditModal({
  topup,
  onClose,
  onDone,
}: {
  topup: TopupRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const locked = !!topup.invoice_id;
  const [gb, setGb] = useState(String(topup.gb));
  const [price, setPrice] = useState(topup.price_toman ? String(Math.round(topup.price_toman)) : '');
  const [note, setNote] = useState(topup.note ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      await api.patch('/api/topups', locked ? { id: topup.id, note } : { id: topup.id, gb: Number(gb), price_toman: price, note });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ذخیره ناموفق بود');
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (!confirm(`ردیف ${formatFromGb(topup.gb)} حذف شود؟ موجودی سرور به همین اندازه عوض می‌شود.`)) return;
    setErr(null);
    setBusy(true);
    try {
      await api.del(`/api/topups?id=${topup.id}`);
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'حذف ناموفق بود');
      setBusy(false);
    }
  }

  return (
    <Modal open title="ویرایش ترافیک" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-xs text-muted">
          ثبت {formatJalaliDay(topup.created_at)}
          {topup.created_by_name ? ` توسط ${topup.created_by_name}` : ''}
        </p>
        {locked ? (
          <Notice type="info">
            این ترافیک از فاکتور {topup.invoice_number} آمده؛ فقط توضیحش ویرایش می‌شود. برای کم کردن،
            «فقط ترافیک» با مقدار منفی ثبت کنید.
          </Notice>
        ) : (
          <div className="grid sm:grid-cols-2 gap-4">
            <Field
              label="مقدار (گیگابایت)"
              hint={Math.abs(Number(gb)) >= 1024 ? `${(Number(gb) / 1024).toLocaleString('fa-IR')} ترابایت` : 'منفی یعنی کسر'}
            >
              <input className="input ltr" inputMode="decimal" value={gb} onChange={(e) => setGb(e.target.value)} />
            </Field>
            <Field label="مبلغ (تومان)" hint="اختیاری">
              <input className="input ltr" inputMode="numeric" value={price} onChange={(e) => setPrice(e.target.value)} />
            </Field>
          </div>
        )}
        <Field label="توضیح">
          <input className="input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </Field>
        {err && <Notice type="error">{err}</Notice>}
        <div className="flex gap-2 justify-between">
          {!locked ? (
            <button type="button" className="btn-danger" onClick={remove} disabled={busy}>حذف</button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
            <button type="button" className="btn-primary" onClick={save} disabled={busy || (!locked && !Number(gb))}>
              {busy ? 'در حال ذخیره…' : 'ذخیره'}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

/**
 * فاکتورهای همین سرور.
 *
 * کنار ترافیک است چون پرسش معمول همین است: «این مشتری پول ترافیکش را
 * داده؟» — بدون رفتن به صفحه فاکتورها و جستجوی نام سرور.
 */
function ServerInvoices({ serverId, tick, onChange }: { serverId: number; tick: number; onChange: () => void }) {
  const { data, loading, error, reload } = useLoad<{
    invoices: (InvoiceLite & { paid_at: string | null; created_at: string; customer_name: string })[];
  }>(`/api/invoices?server_id=${serverId}`);
  const [dialog, setDialog] = useState<{ kind: 'pay' | 'edit'; inv: InvoiceLite } | null>(null);
  const [all, setAll] = useState(false);
  useEffect(() => {
    if (tick) reload();
  }, [tick, reload]);

  const rows = data?.invoices ?? [];
  const shown = all ? rows : rows.slice(0, 8);
  const unpaid = rows.filter((i) => i.status === 'unpaid');
  const unpaidSum = unpaid.reduce((a, i) => a + Number(i.amount_toman), 0);

  const done = () => {
    setDialog(null);
    reload();
    onChange();
  };

  return (
    <section className="card overflow-hidden">
      <div className="px-4 py-3 border-b border-line flex items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold">فاکتورها و پرداخت‌ها</h2>
          {data && (
            <p className="text-[11px] text-muted mt-0.5">
              {rows.length.toLocaleString('fa-IR')} فاکتور
              {unpaid.length > 0 && (
                <span className="text-amber">
                  {' '}· {unpaid.length.toLocaleString('fa-IR')} پرداخت‌نشده ({formatToman(unpaidSum)})
                </span>
              )}
            </p>
          )}
        </div>
        <Link href={`/invoices`} className="text-xs text-muted hover:text-cyan shrink-0">
          همه فاکتورها
        </Link>
      </div>
      <div className="p-4">
        {loading || error || !data ? (
          <LoadState loading={loading} error={error} onRetry={reload}>{null}</LoadState>
        ) : !rows.length ? (
          <p className="text-xs text-muted">برای این سرور فاکتوری صادر نشده.</p>
        ) : (
          <ul className="space-y-2 text-xs">
            {shown.map((inv) => {
              const st = INVOICE_STATUS[inv.status] || INVOICE_STATUS.canceled;
              return (
                <li key={inv.id} className="space-y-1 border-b border-line/60 pb-2 last:border-0 last:pb-0">
                  <div className="flex items-center gap-2">
                    <Link href={`/invoices/${inv.id}`} className="text-cyan hover:underline">
                      <bdi>{inv.number}</bdi>
                    </Link>
                    <span className={`px-1.5 py-0.5 rounded text-[10px] ${st.cls}`}>{st.label}</span>
                    <span className="ms-auto whitespace-nowrap font-medium">{formatToman(inv.amount_toman)}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="text-muted truncate flex-1 min-w-0" title={inv.title}>
                      {INVOICE_KIND[inv.kind] ?? inv.kind} · {inv.title}
                    </span>
                    <span className="text-muted whitespace-nowrap">
                      {formatJalaliDay(inv.paid_at || inv.created_at)}
                    </span>
                  </div>
                  <div className="flex gap-3 justify-end">
                    {inv.status === 'unpaid' && (
                      <button
                        type="button"
                        className="text-ok hover:underline"
                        onClick={() => setDialog({ kind: 'pay', inv })}
                      >
                        ثبت پرداخت
                      </button>
                    )}
                    <button
                      type="button"
                      className="text-muted hover:text-cyan"
                      onClick={() => setDialog({ kind: 'edit', inv })}
                    >
                      ویرایش
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
        {rows.length > 8 && (
          <button type="button" className="text-xs text-cyan mt-3" onClick={() => setAll((v) => !v)}>
            {all ? 'کمتر' : `نمایش همه (${rows.length.toLocaleString('fa-IR')})`}
          </button>
        )}
      </div>
      {dialog?.kind === 'pay' && <MarkPaidModal invoice={dialog.inv} onClose={() => setDialog(null)} onDone={done} />}
      {dialog?.kind === 'edit' && <InvoiceEditModal invoice={dialog.inv} onClose={() => setDialog(null)} onDone={done} />}
    </section>
  );
}

/**
 * وضعیت اولیه ترافیک — برای مشتری‌ای که پیش از پنل ترافیک داشته.
 *
 * دو عدد که فقط با هم معنی دارند: مصرف گذشته، و تاریخی که اندازه‌گیری
 * پنل از آن شروع می‌شود. مصرف گذشته یعنی «تا آن تاریخ»، و اندازه‌گیری
 * از همان تاریخ رویش سوار می‌شود. اگر تاریخ عقب‌تر از واقعیت باشد،
 * بخشی از مصرف دو بار شمرده می‌شود.
 */
function OpeningUsageForm({
  serverId,
  usedBefore,
  countedFrom,
  firstDataDay,
  allMeasuredGb,
  onClose,
  onDone,
}: {
  serverId: number;
  usedBefore: number;
  countedFrom: string | null;
  firstDataDay: string | null;
  allMeasuredGb: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const [amount, setAmount] = useState(
    usedBefore ? String(Number((usedBefore / 1024).toFixed(2))) : '',
  );
  const [unit, setUnit] = useState('TB');
  const [from, setFrom] = useState(countedFrom ?? '');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const gb = Number(amount) * (unit === 'TB' ? 1024 : 1);

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      await api.put('/api/topups', {
        server_id: serverId,
        used_before_gb: gb,
        counted_from: from,
      });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ذخیره وضعیت اولیه ناموفق بود');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title="وضعیت اولیه ترافیک" onClose={onClose}>
      <div className="space-y-4">
        <Notice type="info">
          اگر این مشتری پیش از اضافه‌شدن به پنل ترافیک مصرف کرده، مجموعش را اینجا وارد کنید.
          خودِ خرید را با دکمه «خرید» ثبت کنید؛ این فیلد فقط مصرف گذشته است.
        </Notice>

        {/*
          دو راه برای همان کار وجود دارد و هر دو درست‌اند — ولی با هم
          مصرف را دو بار می‌شمارند. اگر داده روزانه هست، نشانش می‌دهیم و
          راه دوم را یک کلیک می‌کنیم تا کسی هر دو را پر نکند.
        */}
        {firstDataDay && (
          <Notice type="warn">
            برای این سرور از {formatJalaliDay(firstDataDay)} داده روزانه ثبت شده، جمعاً{' '}
            {formatFromGb(allMeasuredGb)}. اگر مصرف گذشته را همان‌جا وارد کرده‌اید، این فیلد را
            صفر بگذارید و فقط تاریخ شروع را عقب ببرید:{' '}
            <button
              type="button"
              className="text-cyan underline"
              onClick={() => {
                setAmount('0');
                setFrom(firstDataDay);
              }}
            >
              تاریخ را روی {firstDataDay} بگذار
            </button>
            <br />
            هر دو را با هم پر نکنید — مصرف دو بار شمرده می‌شود.
          </Notice>
        )}

        <Field label="مصرف پیش از پنل" hint={amount ? `${gb.toLocaleString('fa-IR')} گیگابایت` : undefined}>
          <div className="flex gap-2">
            <input
              className="input ltr flex-1"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="71"
            />
            <select className="input w-24" value={unit} onChange={(e) => setUnit(e.target.value)}>
              <option value="TB">ترابایت</option>
              <option value="GB">گیگابایت</option>
            </select>
          </div>
        </Field>

        <Field
          label="اندازه‌گیری پنل از این تاریخ"
          hint="میلادی، مثل ۲۰۲۶-۰۹-۰۵. معمولاً روزی که ایجنت نصب شد."
        >
          <input
            className="input ltr"
            value={from}
            onChange={(e) => setFrom(e.target.value)}
            placeholder="2026-09-05"
          />
        </Field>

        <Notice type="warn">
          مصرفی که ایجنت پیش از این تاریخ ثبت کرده به حساب نمی‌آید. اگر تاریخ را عقب‌تر از
          واقعیت بگذارید، بخشی از مصرف دو بار شمرده می‌شود.
        </Notice>

        {err && <Notice type="error">{err}</Notice>}

        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
          <button type="button" className="btn" onClick={save} disabled={busy}>
            {busy ? 'در حال ذخیره…' : 'ذخیره'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
