'use client';

import { Field } from '@/components/ui';
import { JalaliDatePicker } from '@/components/JalaliDatePicker';

/**
 * جزئیات پرداختی که بیرون از درگاه گرفته شده (نقد، کارت به کارت، حواله).
 *
 * همان فیلدهایی است که parseManualPayment در سرور می‌خواند، تا هر جا
 * پرداخت دستی ثبت می‌شود — فروش ترافیک، فاکتور دستی، علامت‌زدن پرداخت —
 * یک شکل داشته باشد.
 */
export type ManualPaymentForm = {
  method: string;
  paid_at: string;
  ref: string;
  payment_note: string;
  notify_customer: boolean;
};

const pad = (n: number) => String(n).padStart(2, '0');
export const todayIso = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

export function emptyPayment(): ManualPaymentForm {
  return { method: 'card', paid_at: todayIso(), ref: '', payment_note: '', notify_customer: true };
}

export function PaymentFields({
  value,
  onChange,
}: {
  value: ManualPaymentForm;
  onChange: (v: ManualPaymentForm) => void;
}) {
  const set = (k: keyof ManualPaymentForm, v: string | boolean) => onChange({ ...value, [k]: v });
  return (
    <div className="space-y-4 rounded-lg border border-line p-3">
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="روش پرداخت">
          <select className="input" value={value.method} onChange={(e) => set('method', e.target.value)}>
            <option value="card">کارت به کارت</option>
            <option value="transfer">حواله / واریز</option>
            <option value="cash">نقدی</option>
            <option value="other">سایر</option>
          </select>
        </Field>
        <JalaliDatePicker label="تاریخ پرداخت" value={value.paid_at} onChange={(v) => set('paid_at', v)} max={todayIso()} />
      </div>
      <div className="grid sm:grid-cols-2 gap-4">
        <Field label="شماره پیگیری" hint="اختیاری">
          <input className="input ltr" value={value.ref} maxLength={100} onChange={(e) => set('ref', e.target.value)} />
        </Field>
        <Field label="یادداشت پرداخت" hint="اختیاری">
          <input className="input" value={value.payment_note} maxLength={500} onChange={(e) => set('payment_note', e.target.value)} />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-xs">
        <input
          type="checkbox"
          checked={value.notify_customer}
          onChange={(e) => set('notify_customer', e.target.checked)}
        />
        پیام پرداخت به مشتری و مدیر فرستاده شود
      </label>
    </div>
  );
}
