'use client';

import { useState } from 'react';
import { useLoad } from '@/components/useLoad';
import { Field, Modal, Notice } from '@/components/ui';
import { PaymentFields, emptyPayment } from '@/components/PaymentFields';
import { api, ApiError } from '@/lib/api';

/**
 * فرم ثبت دستی ترافیک.
 *
 * سه حالت دارد، چون در عمل سه اتفاق متفاوت است:
 *   - فقط ترافیک: اضافه/کم کردن موجودی (هدیه، جبران قطعی، اصلاح اشتباه)
 *   - فروش با پرداخت: پول را بیرون از درگاه گرفته‌اید؛ فاکتور پرداخت‌شده
 *     ساخته می‌شود و ترافیک همان لحظه اضافه می‌شود
 *   - فاکتور برای مشتری: فاکتور پرداخت‌نشده؛ ترافیک وقتی اضافه می‌شود که
 *     پرداخت شود (آنلاین در پورتال، یا با «ثبت پرداخت» در صفحه فاکتور)
 *
 * دوره پرسیده نمی‌شود چون ترافیک انقضا ندارد.
 */
type Mode = 'topup' | 'invoice_paid' | 'invoice_unpaid';

type Pkg = { id: number; name: string; gb: number; price_toman: number; is_active: boolean };

export function TopupForm({
  serverId,
  onClose,
  onDone,
}: {
  serverId?: number;
  onClose: () => void;
  onDone: () => void;
}) {
  const servers = useLoad<{ servers: { id: number; name: string; customer_id: number | null }[] }>('/api/servers');
  const packages = useLoad<{ packages: Pkg[] }>('/api/packages');
  const [mode, setMode] = useState<Mode>('topup');
  const [form, setForm] = useState({
    server_id: serverId ? String(serverId) : '',
    package_id: '',
    gb: '',
    unit: 'TB',
    price_toman: '',
    note: '',
  });
  const [pay, setPay] = useState(emptyPayment);

  const amountGb = Number(form.gb) * (form.unit === 'TB' ? 1024 : 1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const server = (servers.data?.servers ?? []).find((s) => String(s.id) === form.server_id);
  const noCustomer = mode !== 'topup' && servers.data && server && !server.customer_id;

  function pickPackage(id: string) {
    const p = (packages.data?.packages ?? []).find((x) => String(x.id) === id);
    setForm((f) =>
      p
        ? {
            ...f,
            package_id: id,
            // اگر بر ترابایت بخش‌پذیر است، به ترابایت نشان بده تا عدد خوانا بماند
            gb: p.gb % 1024 === 0 ? String(p.gb / 1024) : String(p.gb),
            unit: p.gb % 1024 === 0 ? 'TB' : 'GB',
            price_toman: String(Math.round(p.price_toman)),
          }
        : { ...f, package_id: '' },
    );
  }

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      await api.post('/api/topups', {
        mode,
        server_id: Number(form.server_id),
        package_id: form.package_id ? Number(form.package_id) : undefined,
        gb: amountGb,
        price_toman: form.price_toman,
        note: form.note,
        ...(mode === 'invoice_paid' ? pay : {}),
      });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ثبت ناموفق بود');
    } finally {
      setBusy(false);
    }
  }

  const needsPrice = mode !== 'topup';
  const canSave =
    !busy &&
    !!form.server_id &&
    !!amountGb &&
    (!needsPrice || Number(form.price_toman) > 0) &&
    (mode === 'topup' || amountGb > 0) &&
    !noCustomer;

  const modes: [Mode, string, string][] = [
    ['topup', 'فقط ترافیک', 'هدیه، جبران یا اصلاح؛ فاکتوری ساخته نمی‌شود'],
    ['invoice_paid', 'فروش با پرداخت', 'پول گرفته شده؛ فاکتور پرداخت‌شده و ترافیک همین حالا'],
    ['invoice_unpaid', 'فاکتور برای مشتری', 'ترافیک بعد از پرداخت فاکتور اضافه می‌شود'],
  ];

  return (
    <Modal open title="افزودن ترافیک" onClose={onClose}>
      <div className="space-y-4">
        <div className="grid sm:grid-cols-3 gap-2" role="radiogroup" aria-label="نوع ثبت">
          {modes.map(([m, label, hint]) => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={mode === m}
              onClick={() => setMode(m)}
              className={`rounded-lg border p-2 text-right transition ${
                mode === m ? 'border-cyan bg-cyan/10' : 'border-line hover:border-muted'
              }`}
            >
              <div className="text-xs font-bold">{label}</div>
              <div className="text-[11px] text-muted mt-0.5 leading-5">{hint}</div>
            </button>
          ))}
        </div>

        {!serverId && (
          <Field label="سرور">
            <select
              className="input"
              value={form.server_id}
              onChange={(e) => setForm((f) => ({ ...f, server_id: e.target.value }))}
            >
              <option value="">— انتخاب کنید —</option>
              {(servers.data?.servers ?? []).map((sv) => (
                <option key={sv.id} value={sv.id}>{sv.name}</option>
              ))}
            </select>
          </Field>
        )}

        {noCustomer && (
          <Notice type="warn">این سرور به مشتری وصل نیست؛ فاکتور فقط برای سرور مشتری صادر می‌شود. اول در ویرایش سرور مشتری را انتخاب کنید.</Notice>
        )}

        {(packages.data?.packages ?? []).length > 0 && (
          <Field label="بسته" hint="اختیاری — مقدار و مبلغ را پر می‌کند؛ بعد هم قابل تغییر است">
            <select className="input" value={form.package_id} onChange={(e) => pickPackage(e.target.value)}>
              <option value="">— مقدار دلخواه —</option>
              {(packages.data?.packages ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.gb.toLocaleString('fa-IR')} گیگ · {Math.round(p.price_toman).toLocaleString('fa-IR')} تومان
                  {p.is_active ? '' : ' (غیرفعال)'}
                </option>
              ))}
            </select>
          </Field>
        )}

        <div className="grid sm:grid-cols-2 gap-4">
          <Field
            label="مقدار"
            hint={
              form.gb && form.unit === 'TB'
                ? `${amountGb.toLocaleString('fa-IR')} گیگابایت`
                : mode === 'topup'
                  ? 'برای کم کردن یا اصلاح اشتباه، عدد منفی بزنید'
                  : undefined
            }
          >
            <div className="flex gap-2">
              <input
                className="input ltr flex-1"
                value={form.gb}
                inputMode="decimal"
                onChange={(e) => setForm((f) => ({ ...f, gb: e.target.value }))}
                placeholder="1"
              />
              <select
                className="input w-24"
                value={form.unit}
                onChange={(e) => setForm((f) => ({ ...f, unit: e.target.value }))}
              >
                <option value="TB">ترابایت</option>
                <option value="GB">گیگابایت</option>
              </select>
            </div>
          </Field>
          <Field
            label="مبلغ (تومان)"
            hint={
              needsPrice
                ? Number(form.price_toman) > 0
                  ? `${Number(form.price_toman).toLocaleString('fa-IR')} تومان`
                  : 'لازم'
                : 'اختیاری — فقط برای یادداشت'
            }
          >
            <input
              className="input ltr"
              value={form.price_toman}
              inputMode="numeric"
              onChange={(e) => setForm((f) => ({ ...f, price_toman: e.target.value }))}
            />
          </Field>
        </div>

        <Field label="توضیح" hint={mode === 'topup' ? 'مثلاً دلیل هدیه یا اصلاح' : 'روی فاکتور هم نوشته می‌شود'}>
          <input
            className="input"
            value={form.note}
            maxLength={500}
            onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
          />
        </Field>

        {mode === 'invoice_paid' && <PaymentFields value={pay} onChange={setPay} />}

        <Notice type={mode === 'invoice_unpaid' ? 'info' : 'warn'}>
          {mode === 'invoice_unpaid'
            ? 'فاکتور در پورتال مشتری دیده می‌شود و آنلاین قابل پرداخت است. اگر پول را دستی گرفتید، از صفحه فاکتور «ثبت پرداخت» را بزنید تا ترافیک اضافه شود.'
            : 'این ترافیک انقضا ندارد و تا مصرف کامل باقی می‌ماند. با اولین خرید هر سرور، شمارش مصرف از همان روز شروع می‌شود و هشدار اتمام هم از نو مسلح می‌شود.'}
        </Notice>

        {err && <Notice type="error">{err}</Notice>}

        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
          <button type="button" className="btn" onClick={save} disabled={!canSave}>
            {busy
              ? 'در حال ثبت…'
              : mode === 'topup'
                ? 'ثبت ترافیک'
                : mode === 'invoice_paid'
                  ? 'ثبت فروش و پرداخت'
                  : 'صدور فاکتور'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
