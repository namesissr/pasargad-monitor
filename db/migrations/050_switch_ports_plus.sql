-- پورت‌های سوییچ: MAC سرورها از ایجنت، و دلیل نبود پیشنهاد اتصال
--
-- ── چرا MAC از ایجنت ───────────────────────────────────────
--
-- پیشنهاد «این پورت مال کدام سرور است» تا حالا از MAC روی پورت به جدول ARP
-- و از آنجا به آی‌پی سرور می‌رسید. ولی ARP فقط روی گیت‌وی است؛ وقتی
-- سوییچ لایه ۲ است و گیت‌وی بیرون از پنل، این زنجیره پاره است. ایجنت خود
-- سرور MAC کارت‌هایش را می‌داند و هر پنج دقیقه می‌فرستد: MAC روی پورت
-- مستقیم به سرور می‌رسد.
--
-- ── چرا دلیل نبود پیشنهاد ذخیره می‌شود ──────────────────────
--
-- «چرا این پورت پیشنهاد نگرفت» بدون دیدن MACها، ARP و نام همسایه‌ها جواب
-- ندارد. ورکر همان موقع که پیشنهادها را حساب می‌کند، برای پورت‌های بی‌پیشنهاد
-- علت را هم می‌نویسد.
--
-- اجرا روی نصب موجود:
--   docker compose exec -T postgres psql -U pasargad -d pasargad_monitor < db/migrations/050_switch_ports_plus.sql

BEGIN;

CREATE TABLE IF NOT EXISTS server_macs (
  server_id  INT NOT NULL REFERENCES servers(id) ON DELETE CASCADE,
  mac        TEXT NOT NULL,                 -- همیشه aa:bb:cc:dd:ee:ff
  iface      TEXT,
  seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (server_id, mac)
);
CREATE INDEX IF NOT EXISTS server_macs_mac_idx ON server_macs (mac);

ALTER TABLE switch_ports ADD COLUMN IF NOT EXISTS suggest_note TEXT;

COMMIT;
