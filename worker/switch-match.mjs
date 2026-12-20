import { shortHostName } from './nxapi.mjs';

/**
 * پیشنهاد «این پورت مال کدام سرور است».
 *
 * چهار نشانه، به ترتیب اعتبار:
 *   lldp   نام همسایه LLDP/CDP همان نام میزبان سرور است (سرورهایی که
 *          lldpd دارند خودشان را معرفی می‌کنند)
 *   agent  MAC روی پورت، MAC کارت شبکه‌ای است که ایجنت خود سرور فرستاده
 *   arp    MAC دیده‌شده روی پورت، در جدول ARP یکی از سوییچ‌ها، به آی‌پی‌ای
 *          می‌رسد که در پنل مال سرور است
 *   desc   توضیح پورت نام یا آی‌پی اصلی سرور را دارد
 *
 * سه نشانه اول «قوی»اند. توضیح پورت دستی نوشته شده و ممکن است کهنه باشد،
 * پس فقط وقتی به کار می‌رود که هیچ نشانه قوی‌ای نباشد.
 *
 * فقط وقتی پیشنهاد داده می‌شود که دقیقا یک سرور بماند. دو سرور یعنی
 * ابهام، و پیشنهاد مبهم بدتر از نبودنش است — ادمین به آن اعتماد می‌کند.
 *
 * پورت محافظت‌شده و عضو پورت‌چنل اصلا بررسی نمی‌شود. نام LLDP خودش کافی
 * است — نود مجازی‌سازی با ده‌ها MAC ماشین مجازی هم با نامش پیدا می‌شود.
 * ولی نشانه‌های MAC و توضیح فقط وقتی به کار می‌روند که پورت شبیه آپلینک
 * نباشد: بیش از چند MAC، یا همسایه‌ای که سوییچ/روتر است و سرور شناخته‌شده‌ای
 * نیست. استثنا MAC ایجنت است: روی پورتی با MAC زیاد هم پذیرفته می‌شود اگر
 * فقط یک سرور جور دربیاید — همان نود مجازی‌سازی که MAC خودش و MAC
 * ماشین‌هایش روی یک پورت است.
 *
 * MAC یک سرور روی چند پورت دیده می‌شود: پورت لبه‌ای که به آن وصل است و
 * آپلینک‌های مسیر. نشانه ایجنت فقط برای پورتی است که کمترین MAC را دارد.
 *
 * برای پورتی که پیشنهاد نگرفت، اگر notes داده شده، علت نوشته می‌شود.
 *
 * تابع خالص است — بدون دیتابیس — تا بدون سوییچ آزموده شود.
 */

const MAX_SERVER_MACS = 8;

// قابلیت‌هایی که یعنی «همسایه سوییچ یا روتر است». در LLDP حرف S یعنی
// Station (همان سرور)، نه Switch — پس فقط B و R. CDP را سرورها نمی‌فرستند و
// هر همسایه CDP شبکه‌ای است.
const SWITCH_CAPS = ['bridge', 'router', 'switch', 'b', 'r'];

/**
 * ports:     [{id, name, kind, server_id, is_protected, member_of, description,
 *              mac_count, macs: [{mac}], neighbors: [{sys_name, caps}],
 *              suggest_dismissed_server_id}]
 * servers:   [{id, name, hostname, main_ip, ips: [string]}]
 * arp:       [{ip, mac}]
 * agentMacs: [{server_id, mac, iface}] — از ایجنت سرورها
 * notes:     Map اختیاری؛ پورت ← علت نبود پیشنهاد
 *
 * خروجی: Map(port_id ← {server_id, reason}) — فقط پورت‌هایی که پیشنهاد دارند.
 */
export function suggestLinks({ ports, servers, arp, agentMacs = [], notes = null }) {
  const note = (id, text) => notes?.set(id, text);
  const ipToServer = new Map();
  const nameToServer = new Map();
  for (const s of servers) {
    for (const ip of [s.main_ip, ...(s.ips ?? [])]) if (ip) ipToServer.set(String(ip), s.id);
    for (const n of [s.hostname, s.name]) {
      const k = shortHostName(n);
      // نام تکراری بین دو سرور نشانه نیست
      if (k) nameToServer.set(k, nameToServer.has(k) && nameToServer.get(k) !== s.id ? null : s.id);
    }
  }
  const macToIps = new Map();
  for (const a of arp) {
    if (!macToIps.has(a.mac)) macToIps.set(a.mac, new Set());
    macToIps.get(a.mac).add(String(a.ip));
  }
  const serverName = new Map(servers.map((s) => [s.id, s.name]));

  // MAC ایجنت ← سرور؛ MACی که دو سرور گزارش کرده‌اند (کلون ماشین مجازی) نشانه نیست
  const macToAgent = new Map();
  for (const a of agentMacs) {
    const prev = macToAgent.get(a.mac);
    macToAgent.set(a.mac, prev && prev.server_id !== a.server_id ? null : { server_id: a.server_id, iface: a.iface });
  }
  // برای هر MAC ایجنت، پورت(های) با کمترین MAC — همان پورت لبه
  const edgeOf = new Map();
  for (const p of ports) {
    if (p.is_protected || p.member_of) continue;
    for (const m of p.macs ?? []) {
      if (!macToAgent.get(m.mac)) continue;
      const count = p.mac_count ?? (p.macs ?? []).length;
      const cur = edgeOf.get(m.mac);
      if (!cur || count < cur.count) edgeOf.set(m.mac, { count, ids: new Set([p.id]) });
      else if (count === cur.count) cur.ids.add(p.id);
    }
  }

  const out = new Map();
  for (const p of ports) {
    if (p.server_id) continue;
    if (!['ethernet', 'port-channel'].includes(p.kind)) continue;
    if (p.is_protected) {
      note(p.id, 'محافظت‌شده (آپلینک) است و پیشنهاد نمی‌گیرد');
      continue;
    }
    if (p.member_of) {
      note(p.id, `عضو ${p.member_of} است؛ پیشنهاد روی خود پورت‌چنل می‌آید`);
      continue;
    }

    const strong = new Map(); // server_id ← دلیل
    const weak = new Map();
    let unknownSwitchNeighbor = null;
    const unmatchedNames = [];

    for (const n of p.neighbors ?? []) {
      const sid = nameToServer.get(shortHostName(n.sys_name));
      if (sid) strong.set(sid, `همسایه ${n.proto?.toUpperCase() ?? 'LLDP'} خودش را «${n.sys_name}» معرفی می‌کند`);
      else if (n.proto === 'cdp' || (n.caps ?? []).some((c) => SWITCH_CAPS.includes(c))) unknownSwitchNeighbor = n.sys_name || '؟';
      else if (n.sys_name) unmatchedNames.push(n.sys_name);
    }
    const macCount = p.mac_count ?? (p.macs ?? []).length;
    const uplinkLike = Boolean(unknownSwitchNeighbor) || macCount > MAX_SERVER_MACS;

    const agentHits = new Map();
    for (const m of p.macs ?? []) {
      const a = macToAgent.get(m.mac);
      if (a && edgeOf.get(m.mac)?.ids.has(p.id)) {
        agentHits.set(a.server_id, `MAC ${m.mac}${a.iface ? ` (کارت ${a.iface})` : ''} را ایجنت خود سرور فرستاده است`);
      }
    }
    // روی پورت شبیه آپلینک فقط اگر یک سرور جور دربیاید و همسایه سوییچ نباشد
    if (!uplinkLike || (agentHits.size === 1 && !unknownSwitchNeighbor)) {
      for (const [sid, why] of agentHits) if (!strong.has(sid)) strong.set(sid, why);
    }

    if (uplinkLike && !strong.size) {
      note(
        p.id,
        unknownSwitchNeighbor
          ? `همسایه «${unknownSwitchNeighbor}» سوییچ یا روتر است — آپلینک به نظر می‌رسد`
          : `${macCount} MAC روی پورت — شبیه آپلینک یا نود مجازی‌سازی؛ فقط با نام LLDP یا MAC ایجنت پیدا می‌شود`,
      );
      continue;
    }

    const ipsSeen = new Set();
    for (const m of uplinkLike ? [] : p.macs ?? []) {
      for (const ip of macToIps.get(m.mac) ?? []) {
        ipsSeen.add(ip);
        const sid = ipToServer.get(ip);
        if (sid && !strong.has(sid)) strong.set(sid, `آی‌پی ${ip} (MAC ${m.mac}) روی این پورت دیده شد`);
      }
    }

    if (!strong.size && p.description) {
      const d = ` ${String(p.description).toLowerCase()} `;
      for (const s of servers) {
        const tokens = [s.name, s.hostname && shortHostName(s.hostname), s.main_ip].filter(Boolean).map((t) => String(t).toLowerCase());
        // مرز کلمه دستی: «web-1» نباید با «web-10» جور شود
        if (tokens.some((t) => t.length >= 3 && new RegExp(`[^a-z0-9.]${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[^a-z0-9.]`).test(d))) {
          weak.set(s.id, `توضیح پورت «${p.description}» نام یا آی‌پی سرور را دارد`);
        }
      }
    }

    const pick = strong.size ? strong : weak;
    if (pick.size > 1) {
      note(p.id, `مبهم: چند سرور جور درمی‌آیند (${[...pick.keys()].map((id) => serverName.get(id) ?? id).join('، ')})`);
      continue;
    }
    if (pick.size === 1) {
      const [[sid, reason]] = [...pick];
      if (sid === p.suggest_dismissed_server_id) {
        note(p.id, `پیشنهاد «${serverName.get(sid) ?? sid}» قبلا رد شده است`);
        continue;
      }
      out.set(p.id, { server_id: sid, reason, server_name: serverName.get(sid) ?? null });
      continue;
    }

    // هیچ نشانه‌ای: علت از اولین حلقه زنجیره که پاره است
    const why = [];
    if (!(p.macs ?? []).length && !(p.neighbors ?? []).length) {
      why.push('هیچ MAC یا همسایه LLDP روی این پورت دیده نشده');
    } else {
      if (unmatchedNames.length) why.push(`همسایه LLDP «${unmatchedNames[0]}» با نام هیچ سروری جور نیست`);
      if ((p.macs ?? []).length) {
        why.push(
          ipsSeen.size
            ? `آی‌پی ${[...ipsSeen].slice(0, 3).join('، ')} (از ARP) در پنل به سروری وصل نیست`
            : `${macCount} MAC دیده شد ولی نه در جدول ARP سوییچ‌های پنل هست، نه با MAC ایجنت سروری جور است`,
        );
      }
    }
    note(p.id, why.join(' — '));
  }
  return out;
}
