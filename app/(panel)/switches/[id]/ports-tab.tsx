'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLoad } from '@/components/useLoad';
import { UsageBar } from '@/components/Chart';
import { Field, Modal, Mono, Notice } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { faNum, formatBps, formatBytes, formatJalaliTime, timeAgo } from '@/lib/format';
import { ACTION_STATUS, IN_COLOR, InOut, OUT_COLOR, neighborLabel, portState, speedLabel, type ActionRow, type Port, type SwitchInfo } from './shared';
import { SuggestionBox } from './port-modal';

/**
 * سربرگ پورت‌ها: شمارش وضعیت‌ها، نمای جدول یا پنل جلوی سوییچ، مرتب‌سازی و
 * انتخاب ستون، تغییر گروهی، پورت‌های بی‌استفاده و نمودار کوچک یک ساعت.
 *
 * انتخاب نما، فیلتر، مرتب‌سازی و ستون‌ها در مرورگر می‌ماند؛ هر کس جدول را
 * همان‌طور که دوست دارد می‌بیند.
 */

type Chip = 'all' | 'up' | 'down' | 'shut' | 'errdis' | 'noserver' | 'linked' | 'suggested' | 'issues' | 'limited' | 'unused';
type SortKey = 'name' | 'state' | 'speed' | 'live' | 'util' | 'today' | 'month' | 'errors' | 'server' | 'change';
type ColKey = 'link' | 'spark' | 'util' | 'today' | 'month' | 'errors' | 'server' | 'change';

interface ViewPrefs {
  view: 'table' | 'panel';
  chip: Chip;
  sort: SortKey;
  dir: 1 | -1;
  cols: ColKey[];
  showAll: boolean;
  unusedDays: number;
}

const DEFAULT_PREFS: ViewPrefs = {
  view: 'table',
  chip: 'all',
  sort: 'name',
  dir: 1,
  cols: ['link', 'spark', 'today', 'month', 'errors', 'server'],
  showAll: false,
  unusedDays: 30,
};
const PREFS_KEY = 'switch-ports-view:v1';

const COL_LABEL: Record<ColKey, string> = {
  link: 'لینک',
  spark: 'یک ساعت اخیر',
  util: 'درصد ظرفیت',
  today: 'امروز',
  month: 'این ماه',
  errors: 'خطا (ماه)',
  server: 'سرور',
  change: 'آخرین تغییر لینک',
};

interface PortStats {
  spark: { port_id: number; b: number; in_bps: number; out_bps: number }[];
  lastTraffic: { port_id: number; day: string | null }[];
  historySince: string | null;
}

/** «Ethernet1/2» پیش از «Ethernet1/10» */
export function naturalCompare(a: string, b: string): number {
  const x = a.split(/(\d+)/);
  const y = b.split(/(\d+)/);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] ?? '';
    const q = y[i] ?? '';
    if (p === q) continue;
    const isNum = /^\d+$/.test(p) && /^\d+$/.test(q);
    return isNum ? Number(p) - Number(q) : p.localeCompare(q);
  }
  return 0;
}

const isErrDisabled = (p: Port) => p.oper_up !== true && Boolean(p.oper_reason && /err/i.test(p.oper_reason));
const isDown = (p: Port) => p.oper_up === false && p.admin_up !== false;
const utilOf = (p: Port) => (p.speed_mbps ? (Math.max(Number(p.in_bps) || 0, Number(p.out_bps) || 0) / (p.speed_mbps * 1e6)) * 100 : 0);
const actionable = (p: Port) => p.is_present && ['ethernet', 'port-channel'].includes(p.kind);

/**
 * بی‌استفاده: پورت اترنت بی‌سرور و غیرآپلینک که N روز قطع بوده، یا وصل
 * بوده ولی N روز ترافیک واقعی نداشته. تاریخچه کوتاه‌تر از N روز یعنی هنوز
 * نمی‌شود گفت.
 */
function isUnused(p: Port, days: number, last: Map<number, string | null>, since: string | null): boolean {
  if (!p.is_present || p.kind !== 'ethernet' || p.is_protected || p.server_id || p.member_of) return false;
  const cutoff = Date.now() - days * 86_400_000;
  if (p.oper_up !== true) {
    const t = p.last_change_at ?? p.created_at;
    return Boolean(t) && Date.parse(t as string) < cutoff;
  }
  const start = since ?? p.created_at;
  if (!start || Date.parse(start) > cutoff) return false;
  const day = last.get(p.id);
  return !day || Date.parse(day) < cutoff;
}

function loadPrefs(): ViewPrefs {
  try {
    const raw = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    if (raw && typeof raw === 'object') return { ...DEFAULT_PREFS, ...raw };
  } catch {
    // حالت خصوصی مرورگر یا دسترسی مسدود؛ پیش‌فرض
  }
  return DEFAULT_PREFS;
}

export function PortsTab({
  sw,
  ports,
  periodLabel,
  suggestions,
  onOpen,
  onChanged,
}: {
  sw: SwitchInfo;
  ports: Port[];
  periodLabel: string;
  suggestions: Port[];
  onOpen: (id: number) => void;
  onChanged: () => void;
}) {
  const [prefs, setPrefsState] = useState<ViewPrefs>(DEFAULT_PREFS);
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [showCols, setShowCols] = useState(false);
  const [bulk, setBulk] = useState<'shutdown' | 'no_shutdown' | null>(null);
  const [bulkMsg, setBulkMsg] = useState<{ ok: boolean; text: string } | null>(null);

  // پس از نصب در مرورگر؛ در رندر سرور localStorage نیست
  useEffect(() => setPrefsState(loadPrefs()), []);
  const setPrefs = (patch: Partial<ViewPrefs>) =>
    setPrefsState((p) => {
      const next = { ...p, ...patch };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        // نگه نداشتن ترجیح نما مهم نیست
      }
      return next;
    });

  const stats = useLoad<PortStats>(`/api/switches/${sw.id}/metrics?view=portstats`, 60_000);
  const spark = useMemo(() => {
    const m = new Map<number, { i: number[]; o: number[] }>();
    for (const r of stats.data?.spark ?? []) {
      const e = m.get(r.port_id) ?? { i: Array(12).fill(0), o: Array(12).fill(0) };
      e.i[11 - r.b] = r.in_bps;
      e.o[11 - r.b] = r.out_bps;
      m.set(r.port_id, e);
    }
    return m;
  }, [stats.data]);
  const lastTraffic = useMemo(
    () => new Map((stats.data?.lastTraffic ?? []).map((r) => [r.port_id, r.day])),
    [stats.data],
  );
  const since = stats.data?.historySince ?? null;

  const base = useMemo(
    () => ports.filter((p) => prefs.showAll || (actionable(p) && p.is_present)),
    [ports, prefs.showAll],
  );

  const chipTest: Record<Chip, (p: Port) => boolean> = useMemo(
    () => ({
      all: () => true,
      up: (p) => p.oper_up === true,
      down: (p) => isDown(p) && !isErrDisabled(p),
      shut: (p) => p.admin_up === false,
      errdis: isErrDisabled,
      noserver: (p) => p.oper_up === true && !p.server_id && !p.is_protected && !p.member_of && p.kind === 'ethernet',
      linked: (p) => Boolean(p.server_id),
      suggested: (p) => Boolean(p.suggested_server_id && !p.server_id),
      issues: (p) => p.has_incident,
      limited: (p) => Boolean(p.rate_limit_mbps),
      unused: (p) => isUnused(p, prefs.unusedDays, lastTraffic, since),
    }),
    [prefs.unusedDays, lastTraffic, since],
  );
  const counts = useMemo(() => {
    const c = {} as Record<Chip, number>;
    for (const k of Object.keys(chipTest) as Chip[]) c[k] = base.filter(chipTest[k]).length;
    return c;
  }, [base, chipTest]);

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const qMac = q.replace(/[^0-9a-f]/g, '');
    const list = base.filter((p) => {
      if (!chipTest[prefs.chip](p)) return false;
      if (!q) return true;
      const text = [p.name, p.description, p.server_name, p.customer_name, p.vlan, p.note, p.suggested_server_name]
        .concat((p.neighbors ?? []).map((n) => n.sys_name))
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(q));
      // جست‌وجوی MAC با هر قالبی: aabb.ccdd یا aa:bb:cc
      const mac = qMac.length >= 4 && (p.macs ?? []).some((m) => m.mac.replace(/:/g, '').includes(qMac));
      return text || mac;
    });
    const key = (p: Port): number | string => {
      switch (prefs.sort) {
        case 'state':
          return p.admin_up === false ? 3 : isErrDisabled(p) ? 0 : p.oper_up ? 2 : 1;
        case 'speed':
          return p.speed_mbps ?? 0;
        case 'live':
          return Math.max(Number(p.in_bps) || 0, Number(p.out_bps) || 0);
        case 'util':
          return utilOf(p);
        case 'today':
          return p.today_in + p.today_out;
        case 'month':
          return p.month_in + p.month_out;
        case 'errors':
          return p.month_errors;
        case 'server':
          return p.server_name ?? '\uffff';
        case 'change':
          return p.last_change_at ? Date.parse(p.last_change_at) : 0;
        default:
          return p.name;
      }
    };
    return [...list].sort((a, b) => {
      const x = key(a);
      const y = key(b);
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : naturalCompare(String(x), String(y));
      // برابرها همیشه به ترتیب نام
      return c ? c * prefs.dir : naturalCompare(a.name, b.name);
    });
  }, [base, chipTest, prefs.chip, prefs.sort, prefs.dir, search]);

  // انتخاب فقط از پورت‌هایی که هنوز دیده می‌شوند
  const selPorts = visible.filter((p) => selected.has(p.id) && actionable(p));
  const selectable = visible.filter(actionable);
  const allSelected = selectable.length > 0 && selectable.every((p) => selected.has(p.id));
  const toggle = (id: number) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  async function bulkSet(set: Partial<Record<'alert_down' | 'alert_util' | 'is_protected', boolean>>, label: string) {
    setBulkMsg(null);
    try {
      const r = await api.patch<{ updated: number }>('/api/switch-ports', { ids: selPorts.map((p) => p.id), set });
      setBulkMsg({ ok: true, text: `${label}: ${faNum(r.updated)} پورت` });
      onChanged();
    } catch (e) {
      setBulkMsg({ ok: false, text: e instanceof ApiError ? e.message : 'ذخیره انجام نشد' });
    }
  }

  const chips: { key: Chip; label: string; tone?: string; hint?: string }[] = [
    { key: 'all', label: 'همه' },
    { key: 'up', label: 'وصل', tone: 'text-ok' },
    { key: 'down', label: 'قطع', tone: 'text-danger' },
    { key: 'shut', label: 'خاموش (shut)', tone: 'text-amber' },
    { key: 'errdis', label: 'err-disabled', tone: 'text-danger' },
    { key: 'noserver', label: 'وصل ولی بی‌سرور', hint: 'لینک بالاست ولی در پنل به سروری وصل نشده' },
    { key: 'linked', label: 'وصل به سرور' },
    { key: 'suggested', label: 'پیشنهاد اتصال', tone: 'text-amber' },
    { key: 'issues', label: 'رویداد باز', tone: 'text-danger' },
    { key: 'limited', label: 'محدودیت سرعت', tone: 'text-cyan' },
    {
      key: 'unused',
      label: `بی‌استفاده ${faNum(prefs.unusedDays)} روز`,
      hint: 'بی‌سرور و غیرآپلینک، و در این مدت قطع یا بی‌ترافیک (کمتر از ۱۰ مگابایت در روز)',
    },
  ];

  return (
    <div className="space-y-3">
      {suggestions.length > 0 && prefs.chip !== 'suggested' && (
        <div className="border border-amber/30 bg-amber/5 rounded-lg px-3 py-2 text-xs flex items-center gap-2 flex-wrap">
          <span className="me-auto">
            پنل برای {faNum(suggestions.length)} پورت از روی LLDP، MAC ایجنت، جدول MAC/ARP یا توضیح پورت حدس زده به کدام سرور
            وصل است. تا تأیید نکنید چیزی عوض نمی‌شود.
          </span>
          <button type="button" className="btn-ghost text-xs" onClick={() => setPrefs({ chip: 'suggested' })}>
            بررسی پیشنهادها
          </button>
        </div>
      )}
      {prefs.chip === 'suggested' && suggestions.length > 0 && (
        <div className="grid md:grid-cols-2 gap-3">
          {suggestions.map((p) => (
            <div key={p.id} className="card p-3 space-y-2">
              <button type="button" className="text-sm hover:text-cyan" onClick={() => onOpen(p.id)}>
                <Mono>{p.name}</Mono>
                {p.description && <span className="text-muted text-xs ms-2">{p.description}</span>}
              </button>
              <SuggestionBox port={p} onChanged={onChanged} />
            </div>
          ))}
        </div>
      )}

      {/* شمارش وضعیت‌ها؛ هر کدام فیلتر است */}
      <div className="flex gap-1.5 flex-wrap items-center">
        {chips
          .filter((c) => c.key === 'all' || c.key === prefs.chip || counts[c.key] > 0)
          .map((c) => (
            <button
              key={c.key}
              type="button"
              title={c.hint}
              onClick={() => setPrefs({ chip: c.key })}
              className={`px-2.5 py-1 rounded-full text-xs border transition-colors ${
                prefs.chip === c.key ? 'bg-cyan/10 border-cyan/40 text-cyan' : 'border-line text-muted hover:text-white'
              }`}
            >
              <bdi className={prefs.chip === c.key ? '' : c.tone}>{c.label}</bdi>
              <span className="ms-1.5 opacity-80">{faNum(counts[c.key])}</span>
            </button>
          ))}
        {prefs.chip === 'unused' && (
          <select
            className="input max-w-[110px] py-1 text-xs"
            value={prefs.unusedDays}
            onChange={(e) => setPrefs({ unusedDays: Number(e.target.value) })}
          >
            {[7, 30, 90, 180].map((d) => (
              <option key={d} value={d}>
                {faNum(d)} روز
              </option>
            ))}
          </select>
        )}
      </div>
      {prefs.chip === 'unused' && (
        <p className="text-[11px] text-muted">
          پورت اترنت بی‌سرور و غیرآپلینکی که {faNum(prefs.unusedDays)} روز قطع بوده یا ترافیک واقعی نداشته — برای آزاد کردن
          ظرفیت.{since ? ` تاریخچه مصرف این سوییچ از ${formatJalaliTime(since).split(' ')[0]} است.` : ''}
        </p>
      )}

      <section className="card">
        <div className="p-3 sm:p-4 flex items-center gap-2 flex-wrap border-b border-line">
          <input
            className="input max-w-[240px]"
            placeholder="جست‌وجو: پورت، توضیح، سرور، همسایه، MAC"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex rounded-md border border-line overflow-hidden text-xs">
            {(['table', 'panel'] as const).map((v) => (
              <button
                key={v}
                type="button"
                onClick={() => setPrefs({ view: v })}
                className={`px-2.5 py-1.5 ${prefs.view === v ? 'bg-cyan/10 text-cyan' : 'text-muted hover:text-white'}`}
              >
                {v === 'table' ? 'جدول' : 'پنل سوییچ'}
              </button>
            ))}
          </div>
          {prefs.view === 'table' && (
            <div className="relative">
              <button type="button" className="btn-ghost text-xs" onClick={() => setShowCols((x) => !x)}>
                ستون‌ها
              </button>
              {showCols && (
                <div className="absolute z-20 mt-1 end-0 card p-2 space-y-1 text-xs min-w-[170px] shadow-xl">
                  {(Object.keys(COL_LABEL) as ColKey[]).map((k) => (
                    <label key={k} className="flex items-center gap-2 cursor-pointer px-1 py-0.5">
                      <input
                        type="checkbox"
                        checked={prefs.cols.includes(k)}
                        onChange={(e) =>
                          setPrefs({ cols: e.target.checked ? [...prefs.cols, k] : prefs.cols.filter((c) => c !== k) })
                        }
                      />
                      {COL_LABEL[k]}
                    </label>
                  ))}
                </div>
              )}
            </div>
          )}
          <button type="button" className="btn-ghost text-xs" onClick={() => downloadCsv(sw.name, visible)}>
            CSV
          </button>
          <label className="flex items-center gap-1.5 text-xs text-muted cursor-pointer">
            <input type="checkbox" checked={prefs.showAll} onChange={(e) => setPrefs({ showAll: e.target.checked })} />
            ویلن، مدیریت و حذف‌شده‌ها هم
          </label>
          <span className="ms-auto text-[11px] text-muted">
            {faNum(visible.length)} پورت · مصرف ماه: {periodLabel}
          </span>
        </div>

        {selPorts.length > 0 && (
          <BulkBar
            sw={sw}
            count={selPorts.length}
            onSet={bulkSet}
            onAction={setBulk}
            onCsv={() => downloadCsv(sw.name, selPorts)}
            onClear={() => setSelected(new Set())}
          />
        )}
        {bulkMsg && (
          <div className="px-4 pt-3">
            <Notice type={bulkMsg.ok ? 'success' : 'error'}>{bulkMsg.text}</Notice>
          </div>
        )}

        {prefs.view === 'panel' ? (
          <FrontPanel ports={visible} allPorts={ports} onOpen={onOpen} />
        ) : (
          <PortsTable
            ports={visible}
            prefs={prefs}
            setSort={(k) => setPrefs(prefs.sort === k ? { dir: prefs.dir === 1 ? -1 : 1 } : { sort: k, dir: k === 'name' ? 1 : -1 })}
            spark={spark}
            selected={selected}
            allSelected={allSelected}
            onToggle={toggle}
            onToggleAll={() => setSelected(allSelected ? new Set() : new Set(selectable.map((p) => p.id)))}
            onOpen={onOpen}
            empty={ports.length === 0 ? 'هنوز پورتی خوانده نشده است' : 'پورتی با این فیلتر نیست'}
          />
        )}
      </section>

      {bulk && (
        <BulkActionDialog
          sw={sw}
          action={bulk}
          ports={selPorts}
          onClose={() => setBulk(null)}
          onDone={() => {
            onChanged();
            setSelected(new Set());
          }}
        />
      )}
    </div>
  );
}

// ── جدول ───────────────────────────────────────────────────

interface Col {
  key: string;
  label: string;
  sort?: SortKey;
  cls?: string;
  render: (p: Port) => ReactNode;
}

function PortsTable({
  ports,
  prefs,
  setSort,
  spark,
  selected,
  allSelected,
  onToggle,
  onToggleAll,
  onOpen,
  empty,
}: {
  ports: Port[];
  prefs: ViewPrefs;
  setSort: (k: SortKey) => void;
  spark: Map<number, { i: number[]; o: number[] }>;
  selected: Set<number>;
  allSelected: boolean;
  onToggle: (id: number) => void;
  onToggleAll: () => void;
  onOpen: (id: number) => void;
  empty: string;
}) {
  const on = (k: ColKey) => prefs.cols.includes(k);
  const all: (Col | false)[] = [
    {
      key: 'name',
      label: 'پورت',
      sort: 'name',
      render: (p) => {
        const nb = (p.neighbors ?? [])[0];
        return (
          <button type="button" className="text-start hover:text-cyan" onClick={() => onOpen(p.id)}>
            <Mono>{p.name}</Mono>
            {p.is_protected && <span className="ms-1 text-[10px] text-amber" title="محافظت‌شده">⛨</span>}
            {p.description && <span className="block text-[11px] text-muted truncate max-w-[180px]">{p.description}</span>}
            {nb && (
              <span className="block text-[10px] text-muted/80 truncate max-w-[180px] ltr" title={`${nb.proto.toUpperCase()}: ${neighborLabel(nb)}`}>
                ↔ {neighborLabel(nb)}
              </span>
            )}
          </button>
        );
      },
    },
    {
      key: 'state',
      label: 'وضعیت',
      sort: 'state',
      render: (p) => {
        const st = portState(p);
        return (
          <>
            <span className={`badge border ${st.cls}`}>{st.label}</span>
            {p.pending_action && <span className="block text-[10px] text-cyan mt-1">فرمان در جریان…</span>}
            {p.has_incident && <span className="block text-[10px] text-danger mt-1">رویداد باز</span>}
          </>
        );
      },
    },
    on('link') && {
      key: 'link',
      label: 'لینک',
      sort: 'speed',
      cls: 'col-sm',
      render: (p) => (
        <span className="text-xs">
          <span className="ltr">{speedLabel(p.speed_mbps)}</span>
          {p.rate_limit_mbps ? <span className="block text-[10px] text-cyan">سقف {speedLabel(p.rate_limit_mbps)}</span> : null}
          <span className="block text-[10px] text-muted">
            {[p.mode, p.vlan && p.vlan !== p.mode ? `vlan ${p.vlan}` : null, p.member_of].filter(Boolean).join(' · ')}
          </span>
        </span>
      ),
    },
    {
      key: 'live',
      label: 'ورودی / خروجی لحظه‌ای',
      sort: 'live',
      render: (p) => {
        const cap = p.speed_mbps ? p.speed_mbps * 1e6 : 0;
        return (
          <div className="text-xs min-w-[130px]">
            <InOut a={formatBps(p.in_bps)} b={formatBps(p.out_bps)} />
            {cap > 0 && p.oper_up && (
              <div className="mt-1">
                <UsageBar percent={utilOf(p)} />
              </div>
            )}
          </div>
        );
      },
    },
    on('spark') && {
      key: 'spark',
      label: 'یک ساعت',
      cls: 'col-md',
      render: (p) => <Sparkline data={spark.get(p.id)} />,
    },
    on('util') && {
      key: 'util',
      label: 'ظرفیت',
      sort: 'util',
      cls: 'col-sm',
      render: (p) =>
        p.speed_mbps && p.oper_up ? <span className="text-xs">{faNum(utilOf(p).toFixed(utilOf(p) < 10 ? 1 : 0))}٪</span> : <span className="text-muted">—</span>,
    },
    on('today') && {
      key: 'today',
      label: 'امروز',
      sort: 'today',
      cls: 'col-md',
      render: (p) => (
        <span className="text-xs">
          <InOut a={formatBytes(p.today_in)} b={formatBytes(p.today_out)} />
        </span>
      ),
    },
    on('month') && {
      key: 'month',
      label: 'این ماه',
      sort: 'month',
      cls: 'col-sm',
      render: (p) => (
        <span className="text-xs">
          <InOut a={formatBytes(p.month_in)} b={formatBytes(p.month_out)} />
        </span>
      ),
    },
    on('errors') && {
      key: 'errors',
      label: 'خطا (ماه)',
      sort: 'errors',
      cls: 'col-md',
      render: (p) => <span className={`text-xs ${p.month_errors > 0 ? 'text-amber' : 'text-muted'}`}>{faNum(p.month_errors)}</span>,
    },
    on('change') && {
      key: 'change',
      label: 'آخرین تغییر',
      sort: 'change',
      cls: 'col-md',
      render: (p) => (
        <span className="text-xs text-muted" title={p.last_change_at ? formatJalaliTime(p.last_change_at) : ''}>
          {p.last_change_at ? timeAgo(p.last_change_at) : '—'}
        </span>
      ),
    },
    on('server') && {
      key: 'server',
      label: 'سرور',
      sort: 'server',
      cls: 'col-sm',
      render: (p) =>
        p.server_id ? (
          <Link href={`/servers/${p.server_id}`} className="text-xs hover:text-cyan">
            {p.server_name}
            {p.count_traffic && <span className="block text-[10px] text-cyan">مبنای ترافیک</span>}
          </Link>
        ) : p.suggested_server_id ? (
          <button type="button" className="text-xs text-amber hover:text-cyan text-start" onClick={() => onOpen(p.id)}>
            پیشنهاد: {p.suggested_server_name}
          </button>
        ) : (
          <span className="text-muted text-xs" title={p.suggest_note ?? undefined}>
            —{p.suggest_note && <span className="ms-1 cursor-help">ⓘ</span>}
          </span>
        ),
    },
  ];
  const cols = all.filter((c): c is Col => Boolean(c));

  return (
    <div className="table-wrap">
      <table className="tbl">
        <thead>
          <tr>
            <th className="w-8">
              <input type="checkbox" aria-label="انتخاب همه" checked={allSelected} onChange={onToggleAll} />
            </th>
            {cols.map((c) => (
              <th key={c.key} className={c.cls}>
                {c.sort ? (
                  <button
                    type="button"
                    onClick={() => setSort(c.sort as SortKey)}
                    className={`hover:text-cyan ${prefs.sort === c.sort ? 'text-cyan' : ''}`}
                    title="مرتب‌سازی"
                  >
                    {c.label}
                    {prefs.sort === c.sort ? (prefs.dir === 1 ? ' ↑' : ' ↓') : ''}
                  </button>
                ) : (
                  c.label
                )}
              </th>
            ))}
            <th></th>
          </tr>
        </thead>
        <tbody>
          {ports.map((p) => (
            <tr key={p.id} className={`${p.is_present ? '' : 'opacity-50'} ${selected.has(p.id) ? 'bg-cyan/5' : ''}`}>
              <td>
                {actionable(p) && (
                  <input type="checkbox" aria-label={`انتخاب ${p.name}`} checked={selected.has(p.id)} onChange={() => onToggle(p.id)} />
                )}
              </td>
              {cols.map((c) => (
                <td key={c.key} className={c.cls}>
                  {c.render(p)}
                </td>
              ))}
              <td>
                <button type="button" className="btn-ghost text-xs" onClick={() => onOpen(p.id)}>
                  جزئیات
                </button>
              </td>
            </tr>
          ))}
          {ports.length === 0 && (
            <tr>
              <td colSpan={cols.length + 2} className="text-center text-muted text-xs py-8">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

/** نمودار کوچک یک ساعت اخیر: ورودی و خروجی، هر نقطه پنج دقیقه */
function Sparkline({ data }: { data?: { i: number[]; o: number[] } }) {
  if (!data) return <span className="text-muted text-[10px]">—</span>;
  const W = 72;
  const H = 20;
  const max = Math.max(1e6, ...data.i, ...data.o);
  const pts = (arr: number[]) =>
    arr.map((v, k) => `${((k / (arr.length - 1)) * W).toFixed(1)},${(H - 1 - (v / max) * (H - 2)).toFixed(1)}`).join(' ');
  const peak = Math.max(...data.i, ...data.o);
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="block" role="img" aria-label={`اوج ${formatBps(peak)}`}>
      <title>{`اوج یک ساعت: ${formatBps(peak)}`}</title>
      <polyline points={pts(data.i)} fill="none" stroke={IN_COLOR} strokeWidth="1.3" />
      <polyline points={pts(data.o)} fill="none" stroke={OUT_COLOR} strokeWidth="1.3" />
    </svg>
  );
}

// ── پنل جلوی سوییچ ─────────────────────────────────────────

/** گروه و جای پورت از نامش: Ethernet1/7 ← گروه Ethernet1، جای ۷ */
function slotOf(name: string): { group: string; pos: number } | null {
  const m = /^(.*?)(\d+)$/.exec(name);
  if (!m) return null;
  return { group: m[1], pos: Number(m[2]) };
}

// رنگ پر: نوشته تیره؛ رنگ کم‌رنگ روی زمینه تیره: نوشته روشن
const DARK = 'text-black/70';
const LIGHT = 'text-white/80';

function squareStyle(p: Port): { bg: string; label: string } {
  if (p.admin_up === false) return { bg: `bg-amber/25 border-amber/60 ${LIGHT}`, label: 'خاموش (shut)' };
  if (isErrDisabled(p)) return { bg: `bg-danger border-danger ${DARK}`, label: 'err-disabled' };
  if (p.oper_up) {
    const u = utilOf(p);
    if (u >= 90) return { bg: `bg-danger/80 border-danger ${DARK}`, label: 'وصل — نزدیک اشباع' };
    if (u >= 70) return { bg: `bg-amber border-amber ${DARK}`, label: 'وصل — پرمصرف' };
    if (u >= 1) return { bg: `bg-ok border-ok ${DARK}`, label: 'وصل' };
    return { bg: `bg-ok/45 border-ok/60 ${LIGHT}`, label: 'وصل — بی‌ترافیک' };
  }
  if (p.server_id || p.alert_down) return { bg: `bg-danger/40 border-danger/70 ${LIGHT}`, label: 'قطع (به سرور وصل است)' };
  return { bg: `bg-line border-line ${LIGHT}`, label: 'قطع' };
}

function FrontPanel({ ports, allPorts, onOpen }: { ports: Port[]; allPorts: Port[]; onOpen: (id: number) => void }) {
  const shown = new Set(ports.map((p) => p.id));
  const eth = allPorts.filter((p) => p.kind === 'ethernet' && p.is_present);
  const groups = new Map<string, { pos: number; p: Port }[]>();
  for (const p of eth) {
    const s = slotOf(p.name);
    if (!s) continue;
    if (!groups.has(s.group)) groups.set(s.group, []);
    groups.get(s.group)?.push({ pos: s.pos, p });
  }
  const others = allPorts.filter((p) => p.is_present && (p.kind === 'port-channel' || p.kind === 'mgmt'));

  return (
    <div className="p-4 space-y-4">
      {groups.size === 0 && <p className="text-xs text-muted text-center py-6">پورت اترنتی خوانده نشده است.</p>}
      {[...groups.entries()]
        .sort((a, b) => naturalCompare(a[0], b[0]))
        .map(([g, items]) => {
          items.sort((a, b) => a.pos - b.pos);
          // مثل جلوی سوییچ: فرد بالا، زوج پایین؛ گروه کوچک (بریک‌اوت) یک ردیف
          const twoRows = items.length > 4;
          const top = twoRows ? items.filter((x) => x.pos % 2 === 1) : items;
          const bottom = twoRows ? items.filter((x) => x.pos % 2 === 0) : [];
          return (
            <div key={g}>
              <p className="text-[11px] text-muted mb-1.5 ltr text-start">{g.replace(/\/$/, '')}</p>
              <div className="overflow-x-auto max-w-full" dir="ltr">
                <div className="inline-flex flex-col gap-1.5 bg-panel2 rounded-md p-2 border border-line">
                  {[top, bottom].filter((r) => r.length).map((row, ri) => (
                    <div key={ri} className="flex gap-1">
                      {row.map(({ pos, p }) => (
                        <PortSquare key={p.id} p={p} pos={pos} dim={!shown.has(p.id)} onOpen={onOpen} />
                      ))}
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      {others.length > 0 && (
        <div className="flex gap-1.5 flex-wrap" dir="ltr">
          {others.map((p) => {
            const st = squareStyle(p);
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => onOpen(p.id)}
                className={`px-2 py-0.5 rounded text-[11px] border ${st.bg} ${shown.has(p.id) ? '' : 'opacity-30'}`}
                title={`${p.name} — ${st.label}`}
              >
                {p.name}
              </button>
            );
          })}
        </div>
      )}
      <div className="flex gap-3 flex-wrap text-[10px] text-muted">
        {[
          ['bg-ok', 'وصل'],
          ['bg-ok/45', 'وصل، بی‌ترافیک'],
          ['bg-amber', 'بیش از ۷۰٪'],
          ['bg-danger/80', 'بیش از ۹۰٪ یا err-disabled'],
          ['bg-danger/40', 'قطع، با سرور'],
          ['bg-line', 'قطع'],
          ['bg-amber/25', 'shut'],
        ].map(([c, l]) => (
          <span key={l} className="flex items-center gap-1">
            <span className={`inline-block w-2.5 h-2.5 rounded-sm ${c}`} />
            {l}
          </span>
        ))}
        <span>· نقطه سفید: وصل به سرور · حاشیه زرد: محافظت‌شده · نقطه قرمز: رویداد باز</span>
      </div>
    </div>
  );
}

function PortSquare({ p, pos, dim, onOpen }: { p: Port; pos: number; dim: boolean; onOpen: (id: number) => void }) {
  const st = squareStyle(p);
  const tip = [
    p.name,
    p.description,
    st.label,
    p.server_name && `سرور: ${p.server_name}`,
    p.oper_up ? `↓ ${formatBps(p.out_bps)}  ↑ ${formatBps(p.in_bps)}` : p.oper_reason,
    p.speed_mbps ? speedLabel(p.speed_mbps) : null,
  ]
    .filter(Boolean)
    .join('\n');
  return (
    <button
      type="button"
      onClick={() => onOpen(p.id)}
      title={tip}
      aria-label={tip}
      className={`relative w-7 h-6 rounded-sm border text-[9px] leading-none flex items-end justify-center pb-0.5 font-bold transition-opacity ${st.bg} ${
        p.is_protected ? 'ring-1 ring-amber ring-offset-1 ring-offset-panel2' : ''
      } ${dim ? 'opacity-25' : ''} hover:brightness-125`}
    >
      {pos}
      {p.server_id && <span className="absolute top-0.5 start-0.5 w-1 h-1 rounded-full bg-white" />}
      {p.has_incident && <span className="absolute -top-1 -end-1 w-2 h-2 rounded-full bg-danger border border-panel2" />}
    </button>
  );
}

// ── تغییر گروهی ─────────────────────────────────────────────

function BulkBar({
  sw,
  count,
  onSet,
  onAction,
  onCsv,
  onClear,
}: {
  sw: SwitchInfo;
  count: number;
  onSet: (set: Partial<Record<'alert_down' | 'alert_util' | 'is_protected', boolean>>, label: string) => void;
  onAction: (a: 'shutdown' | 'no_shutdown') => void;
  onCsv: () => void;
  onClear: () => void;
}) {
  const pair = (label: string, key: 'alert_down' | 'alert_util' | 'is_protected') => (
    <span className="inline-flex items-center gap-1 text-xs">
      <span className="text-muted">{label}:</span>
      <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={() => onSet({ [key]: true }, `${label} روشن شد`)}>
        روشن
      </button>
      <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={() => onSet({ [key]: false }, `${label} خاموش شد`)}>
        خاموش
      </button>
    </span>
  );
  return (
    <div className="px-3 sm:px-4 py-2.5 border-b border-line bg-cyan/5 flex items-center gap-x-4 gap-y-2 flex-wrap">
      <span className="text-sm font-bold">{faNum(count)} پورت انتخاب شده</span>
      {pair('هشدار قطعی', 'alert_down')}
      {pair('هشدار اشباع', 'alert_util')}
      {pair('محافظت', 'is_protected')}
      {sw.can_write && (
        <span className="inline-flex gap-1">
          <button type="button" className="btn-danger text-xs px-2 py-1" onClick={() => onAction('shutdown')}>
            خاموش کردن
          </button>
          <button type="button" className="btn-primary text-xs px-2 py-1" onClick={() => onAction('no_shutdown')}>
            روشن کردن
          </button>
        </span>
      )}
      <button type="button" className="btn-ghost text-xs px-2 py-1" onClick={onCsv}>
        CSV انتخاب‌شده‌ها
      </button>
      <button type="button" className="text-xs text-muted hover:text-white ms-auto" onClick={onClear}>
        لغو انتخاب
      </button>
    </div>
  );
}

interface BulkResult {
  queued: { id: number; port_id: number; name: string }[];
  skipped: { port_id: number; name: string | null; reason: string }[];
}

function BulkActionDialog({
  sw,
  action,
  ports,
  onClose,
  onDone,
}: {
  sw: SwitchInfo;
  action: 'shutdown' | 'no_shutdown';
  ports: Port[];
  onClose: () => void;
  onDone: () => void;
}) {
  const isShut = action === 'shutdown';
  const [reason, setReason] = useState('');
  const [save, setSave] = useState(false);
  const [typed, setTyped] = useState('');
  const [phase, setPhase] = useState<'form' | 'running' | 'done'>('form');
  const [result, setResult] = useState<BulkResult | null>(null);
  const [status, setStatus] = useState<Map<number, ActionRow>>(new Map());
  const [err, setErr] = useState<string | null>(null);

  // پیش‌بینی همان قاعده‌های سرور، تا پیش از اجرا دیده شود چه چیزی کنار می‌رود
  const skipNow = ports.filter((p) => (isShut && p.is_protected) || (isShut ? p.admin_up === false : p.admin_up === true));
  const linked = ports.filter((p) => isShut && p.server_id && !p.is_protected);
  const needTyping = linked.length > 0;
  const ready = !needTyping || typed.trim() === String(ports.length) || typed.trim() === faNum(ports.length);

  async function run() {
    setPhase('running');
    setErr(null);
    try {
      const r = await api.post<BulkResult>('/api/switch-actions/bulk', {
        port_ids: ports.map((p) => p.id),
        action,
        reason,
        save_config: save && sw.can_save,
      });
      setResult(r);
      onDone();
      // ورکر صف را به ترتیب اجرا می‌کند؛ تا سه دقیقه دنبال نتیجه‌ها
      const ids = new Set(r.queued.map((q) => q.id));
      for (let i = 0; i < 90 && ids.size; i++) {
        await new Promise((res) => setTimeout(res, 2000));
        const list = await api.get<{ actions: ActionRow[] }>(`/api/switch-actions?switch_id=${sw.id}`);
        const m = new Map<number, ActionRow>();
        for (const a of list.actions) if (ids.has(a.id)) m.set(a.id, a);
        setStatus(m);
        if ([...ids].every((id) => ['done', 'failed'].includes(m.get(id)?.status ?? ''))) break;
      }
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ثبت درخواست ناموفق بود');
    }
    setPhase('done');
  }

  return (
    <Modal open wide title={isShut ? `خاموش کردن ${faNum(ports.length)} پورت` : `روشن کردن ${faNum(ports.length)} پورت`} onClose={phase === 'running' ? () => {} : onClose}>
      <div className="space-y-4">
        {phase === 'form' && (
          <>
            <div className="table-wrap max-h-[240px] overflow-y-auto">
              <table className="tbl">
                <tbody>
                  {ports.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <Mono>{p.name}</Mono>
                      </td>
                      <td className="text-xs text-muted">{p.description ?? ''}</td>
                      <td className="text-xs">{p.server_name ?? ''}</td>
                      <td className="text-[11px] text-amber">
                        {isShut && p.is_protected
                          ? 'محافظت‌شده — رد می‌شود'
                          : isShut && p.admin_up === false
                            ? 'همین حالا خاموش است'
                            : !isShut && p.admin_up === true
                              ? 'همین حالا روشن است'
                              : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {skipNow.length > 0 && (
              <p className="text-[11px] text-muted">
                {faNum(skipNow.length)} پورت تغییری نمی‌کند یا محافظت‌شده است؛ بقیه به ترتیب در صف می‌روند.
              </p>
            )}
            {linked.length > 0 && (
              <Notice type="error">
                {faNum(linked.length)} پورت به سرور وصل است ({linked.slice(0, 4).map((p) => p.server_name).join('، ')}
                {linked.length > 4 ? '، …' : ''}) و آن سرورها قطع می‌شوند.
              </Notice>
            )}
            <Field label="دلیل" hint="برای همه این پورت‌ها در تاریخچه می‌ماند">
              <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="مثلا: جابه‌جایی رک" />
            </Field>
            {needTyping && (
              <Field label={`برای تأیید، تعداد پورت‌ها را بنویسید: ${faNum(ports.length)}`}>
                <input className="input ltr max-w-[120px]" value={typed} onChange={(e) => setTyped(e.target.value)} />
              </Field>
            )}
            <label className={`flex items-start gap-2 text-xs ${sw.can_save ? 'cursor-pointer' : 'opacity-60'}`}>
              <input type="checkbox" className="mt-0.5" checked={save && sw.can_save} disabled={!sw.can_save} onChange={(e) => setSave(e.target.checked)} />
              <span>
                ماندگار پس از ریبوت (copy running-config startup-config)
                <span className="block text-muted mt-0.5">یک بار، پس از آخرین پورت؛ هر تغییر ذخیره‌نشده دیگری روی سوییچ هم ذخیره می‌شود.</span>
              </span>
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" className="btn-ghost" onClick={onClose}>
                انصراف
              </button>
              <button type="button" className={isShut ? 'btn-danger' : 'btn-primary'} onClick={run} disabled={!ready}>
                {isShut ? 'خاموش شوند' : 'روشن شوند'}
              </button>
            </div>
          </>
        )}

        {phase !== 'form' && (
          <>
            {phase === 'running' && (
              <div className="flex items-center gap-3 text-sm text-muted">
                <span className="w-4 h-4 border-2 border-cyan/30 border-t-cyan rounded-full animate-spin" />
                در حال اجرا روی سوییچ، پورت به پورت…
              </div>
            )}
            {err && <Notice type="error">{err}</Notice>}
            {result && (
              <div className="table-wrap max-h-[320px] overflow-y-auto">
                <table className="tbl">
                  <tbody>
                    {result.queued.map((q) => {
                      const a = status.get(q.id);
                      const st = ACTION_STATUS[a?.status ?? 'pending'];
                      return (
                        <tr key={q.id}>
                          <td>
                            <Mono>{q.name}</Mono>
                          </td>
                          <td>
                            <span className={`badge border ${st?.cls ?? ''}`}>{st?.label ?? a?.status}</span>
                          </td>
                          <td className="text-xs">{a?.result ?? ''}</td>
                        </tr>
                      );
                    })}
                    {result.skipped.map((s) => (
                      <tr key={`s${s.port_id}`}>
                        <td>
                          <Mono>{s.name ?? String(s.port_id)}</Mono>
                        </td>
                        <td>
                          <span className="badge border bg-line text-muted border-line">رد شد</span>
                        </td>
                        <td className="text-xs text-muted">{s.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {phase === 'done' && (
              <div className="flex justify-end">
                <button type="button" className="btn-ghost" onClick={onClose}>
                  بستن
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

// ── خروجی CSV ──────────────────────────────────────────────

/** نقل‌قول و خنثی‌کردن فرمول اکسل؛ توضیح پورت از سوییچ می‌آید و دست‌نوشته است */
function cell(v: unknown): string {
  if (v === null || v === undefined) return '';
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function downloadCsv(switchName: string, ports: Port[]) {
  const head = [
    'پورت', 'توضیح', 'وضعیت', 'سرعت (Mbps)', 'حالت', 'ویلن', 'ورودی لحظه‌ای (bps)', 'خروجی لحظه‌ای (bps)',
    'درصد ظرفیت', 'ورودی امروز (بایت)', 'خروجی امروز (بایت)', 'ورودی ماه (بایت)', 'خروجی ماه (بایت)', 'خطای ماه',
    'سرور', 'مشتری', 'همسایه', 'تعداد MAC', 'محدودیت (Mbps)', 'محافظت‌شده', 'آخرین تغییر لینک',
  ];
  const lines = [head.join(',')];
  for (const p of ports) {
    const nb = (p.neighbors ?? [])[0];
    lines.push(
      [
        cell(p.name), cell(p.description), cell(portState(p).label), cell(p.speed_mbps), cell(p.mode), cell(p.vlan),
        Math.round(Number(p.in_bps) || 0), Math.round(Number(p.out_bps) || 0), utilOf(p).toFixed(1),
        Math.round(p.today_in), Math.round(p.today_out), Math.round(p.month_in), Math.round(p.month_out), p.month_errors,
        cell(p.server_name), cell(p.customer_name), cell(nb ? neighborLabel(nb) : ''), cell(p.mac_count),
        cell(p.rate_limit_mbps), p.is_protected ? 'بله' : '', cell(p.last_change_at),
      ].join(','),
    );
  }
  // BOM لازم است وگرنه اکسل فارسی را خراب نشان می‌دهد
  const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${switchName.replace(/[^A-Za-z0-9._-]+/g, '_') || 'switch'}-ports.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
