'use client';

import { useState } from 'react';
import { Field, Modal, Notice } from '@/components/ui';
import { JalaliDatePicker } from '@/components/JalaliDatePicker';
import { PaymentFields, emptyPayment } from '@/components/PaymentFields';
import { api, ApiError } from '@/lib/api';
import { formatToman } from '@/lib/format';

/**
 * دیالوگ‌های دستی فاکتور: ثبت پرداخت با جزئیات، و ویرایش.
 *
 * هر سه صفحه‌ای که فاکتور نشان می‌دهند (فهرست، جزئیات، صفحه سرور) همین
 * دو را باز می‌کنند تا رفتارشان یکی بماند.
 */
export type InvoiceLite = {
  id: number;
  number: string;
  title: string;
  kind: string;
  status: string;
  amount_toman: number;
  due_at: string | null;
  note?: string | null;
  traffic_gb?: number | null;
  customer_name?: string | null;
};

export function MarkPaidModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: InvoiceLite;
  onClose: () => void;
  onDone: () => void;
}) {
  const [pay, setPay] = useState(emptyPayment);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      await api.patch('/api/invoices', { id: invoice.id, action: 'mark_paid', ...pay });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ثبت پرداخت ناموفق بود');
    } finally {
      setBusy(false);
    }
  }

  const effect =
    invoice.kind === 'traffic'
      ? `${(invoice.traffic_gb ?? 0).toLocaleString('fa-IR')} گیگابایت ترافیک به سرور اضافه می‌شود.`
      : invoice.kind === 'renewal'
        ? 'سرویس سرور تمدید می‌شود.'
        : invoice.kind === 'order'
          ? 'سفارش پرداخت‌شده ثبت و برای تحویل آماده می‌شود.'
          : null;

  return (
    <Modal open title={`ثبت پرداخت فاکتور ${invoice.number}`} onClose={onClose}>
      <div className="space-y-4">
        <div className="text-sm">
          <div className="font-bold">{invoice.title}</div>
          <div className="text-muted text-xs mt-1">
            {invoice.customer_name ? `${invoice.customer_name} · ` : ''}
            {formatToman(invoice.amount_toman)}
          </div>
        </div>
        <PaymentFields value={pay} onChange={setPay} />
        {effect && <Notice type="info">{effect}</Notice>}
        {err && <Notice type="error">{err}</Notice>}
        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
          <button type="button" className="btn-primary" onClick={save} disabled={busy}>
            {busy ? 'در حال ثبت…' : 'ثبت پرداخت'}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function InvoiceEditModal({
  invoice,
  onClose,
  onDone,
}: {
  invoice: InvoiceLite;
  onClose: () => void;
  onDone: () => void;
}) {
  const noteOnly = invoice.status !== 'unpaid';
  const [form, setForm] = useState({
    title: invoice.title,
    amount_toman: String(Math.round(invoice.amount_toman)),
    due_at: invoice.due_at ? invoice.due_at.slice(0, 10) : '',
    note: invoice.note ?? '',
    traffic_gb: invoice.traffic_gb ? String(invoice.traffic_gb) : '',
  });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function save() {
    setErr(null);
    setBusy(true);
    try {
      await api.patch('/api/invoices', { id: invoice.id, action: 'edit', ...form });
      onDone();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'ذخیره ناموفق بود');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open title={`ویرایش فاکتور ${invoice.number}`} onClose={onClose}>
      <div className="space-y-4">
        {noteOnly ? (
          <Notice type="info">
            فاکتور {invoice.status === 'paid' ? 'پرداخت‌شده' : 'لغوشده'} فقط یادداشتش ویرایش می‌شود؛ مبلغ و
            عنوانش سند پرداخت است.
          </Notice>
        ) : (
          <>
            <Field label="عنوان">
              <input
                className="input"
                value={form.title}
                maxLength={300}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              />
            </Field>
            <div className="grid sm:grid-cols-2 gap-4">
              <Field
                label="مبلغ (تومان)"
                hint={Number(form.amount_toman) > 0 ? formatToman(Number(form.amount_toman)) : undefined}
              >
                <input
                  className="input ltr"
                  inputMode="numeric"
                  value={form.amount_toman}
                  onChange={(e) => setForm((f) => ({ ...f, amount_toman: e.target.value }))}
                />
              </Field>
              {invoice.kind === 'traffic' && (
                <Field label="ترافیک (گیگابایت)" hint="بعد از پرداخت به سرور اضافه می‌شود">
                  <input
                    className="input ltr"
                    inputMode="decimal"
                    value={form.traffic_gb}
                    onChange={(e) => setForm((f) => ({ ...f, traffic_gb: e.target.value }))}
                  />
                </Field>
              )}
            </div>
            <div className="flex items-end gap-2">
              <div className="flex-1">
                <JalaliDatePicker
                  label="سررسید"
                  value={form.due_at}
                  onChange={(v) => setForm((f) => ({ ...f, due_at: v }))}
                />
              </div>
              {form.due_at && (
                <button
                  type="button"
                  className="text-xs text-muted hover:text-danger pb-2"
                  onClick={() => setForm((f) => ({ ...f, due_at: '' }))}
                >
                  بدون سررسید
                </button>
              )}
            </div>
          </>
        )}
        <Field label="یادداشت داخلی" hint="مشتری نمی‌بیند">
          <textarea
            className="input h-20 resize-none"
            value={form.note}
            maxLength={2000}
            onChange={(e) => setForm((f) => ({ ...f, note: e.target.value }))}
          />
        </Field>
        {err && <Notice type="error">{err}</Notice>}
        <div className="flex gap-2 justify-end">
          <button type="button" className="btn-ghost" onClick={onClose}>انصراف</button>
          <button type="button" className="btn-primary" onClick={save} disabled={busy}>
            {busy ? 'در حال ذخیره…' : 'ذخیره'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
