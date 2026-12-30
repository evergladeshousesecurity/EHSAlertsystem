import { DurableObject } from "cloudflare:workers";
import VISITOR from "./visitor.html";
import DESK from "./desk.html";

// What the officer can answer. Only the number travels, never free text.
const REPLIES = ["On my way now", "Be there in 5 minutes", "With someone, please wait"];
const KINDS = ["Visitor", "Contractor", "Delivery", "Resident"];
const MAX_OFFICERS = 60;
const REPLY_WINDOW_S = 15 * 60;
const SHIFT_S = 12 * 3600;       // duty switches itself off after this long
const REMIND_S = 30;
const MAX_ON_DUTY = 6;  // one parallel group, within the free outbound connection budget
const BATCH = 30;
const retention = env => {
  const d = Number(env.RETENTION_DAYS);
  return Number.isInteger(d) && d >= 1 && d <= 365 ? d : 90;
};

const LIMITS = {
  perPhone: { count: 16, seconds: 5 * 60 },   // one internet connection (people on the same Wi-Fi share it)
  perSignBurst: { count: 6, seconds: 60 },   // everyone at one sign, short term
  perSignHour: { count: 40, seconds: 3600 }, // everyone at one sign, long term
  signIn: { count: 8, seconds: 15 * 60 }     // wrong sign-in codes from one address
};

const CODE = /^[A-Za-z0-9]{20,40}$/;
const VISIT = /^[a-f0-9]{32}$/;
const now = () => Math.floor(Date.now() / 1000);

/* ---------- helpers ---------- */

const enc = new TextEncoder();
const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");

async function sign(env, text) {
  const key = await crypto.subtle.importKey("raw", enc.encode(env.SIGNING_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(text))));
}

function same(a, b) {
  const x = enc.encode(a), y = enc.encode(b);
  return x.length === y.length && crypto.subtle.timingSafeEqual(x, y);
}

function findDoor(env, code) {
  if (!CODE.test(code)) return null;
  let found = null;
  for (const [c, door] of Object.entries(JSON.parse(env.DOORS))) if (same(c, code)) found = { code: c, ...door };
  return found;
}

const desk = env => env.DESK.get(env.DESK.idFromName("desk"));
const signId = async (env, code) => (await sign(env, "door|" + code)).slice(0, 12);

// An IPv6 household gets a whole /64, so count the /64 and not the single address. Only a keyed hash is stored.
async function phoneId(env, request) {
  let ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (ip.includes(":")) {
    const [head, tail] = ip.split("::");
    const h = head ? head.split(":") : [], tl = tail ? tail.split(":") : [];
    const full = tail === undefined ? h : [...h, ...Array(Math.max(0, 8 - h.length - tl.length)).fill("0"), ...tl];
    ip = full.slice(0, 4).map(p => p.padStart(4, "0")).join(":").toLowerCase();
  }
  return (await sign(env, "phone|" + ip)).slice(0, 32);
}

const SAFE = {
  "cache-control": "no-store",
  "referrer-policy": "same-origin",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow",
  "strict-transport-security": "max-age=31536000",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
  "cross-origin-opener-policy": "same-origin",
  "cross-origin-resource-policy": "same-origin"
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { ...SAFE, "content-type": "application/json", "content-security-policy": "default-src 'none'" } });

function page(template, data, status = 200) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  const safe = JSON.stringify(data).replace(/</g, "\\u003c");
  const html = template.replaceAll("%NONCE%", nonce).replace("%DATA%", () => safe);
  return new Response(html, {
    status,
    headers: {
      ...SAFE,
      "content-type": "text/html; charset=utf-8",
      "content-security-policy":
        `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; font-src data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`
    }
  });
}

const COOKIE = "__Host-desk";
async function officerCookie(env, o, keep) {
  const life = keep ? 30 * 86400 : SHIFT_S, body = `${o.id}.${o.ver}.${now() + life}`;
  return `${COOKIE}=${body}.${await sign(env, "session|" + body)}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${life}`;
}
async function signedIn(env, request) {
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([a-z0-9]{5,16})\\.(\\d{1,6})\\.(\\d{10})\\.([a-f0-9]{64})(?:;|$)`).exec(request.headers.get("cookie") || "");
  if (!m || Number(m[3]) <= now() || !same(m[4], await sign(env, `session|${m[1]}.${m[2]}.${m[3]}`))) return null;
  return { id: m[1], ver: Number(m[2]) };
}

const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789"; // no look-alikes
function random(n) {
  let out = "";
  while (out.length < n) for (const b of crypto.getRandomValues(new Uint8Array(n * 2))) if (b < 216 && out.length < n) out += LETTERS[b % 54];
  return out;
}

async function readJson(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buf = new Uint8Array(4096);
  let n = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      if (n + value.length > buf.length) { await reader.cancel(); return null; }
      buf.set(value, n);
      n += value.length;
    }
    const parsed = JSON.parse(new TextDecoder().decode(buf.subarray(0, n)));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch { return null; }
}

// One line of plain text: no control or direction-changing characters, fixed maximum length.
const line = (v, max) => typeof v === "string"
  ? v.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, " ").replace(/\s+/g, " ").trim().slice(0, max) : "";

const uid = () => hex(crypto.getRandomValues(new Uint8Array(16)));
const reference = () => "QR-" + uid().slice(0, 12).toUpperCase();
const err = (error, status = 400) => ({ error, status });


const ZONE = "America/New_York";
const day = new Intl.DateTimeFormat("sv-SE", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" });
const fields = 'ref, place, at, localday, reply, answered, officer, kind, name, company, unit, outcome, hold, closed, arrived';
const resultNames = {
  accepted: "Accepted by ntfy", rejected: "Rejected by ntfy", unknown: "Acceptance unknown"
};

// The only public notification link opens a login-protected desk. No access
// credentials, visit keys, caller details or reply authority go through ntfy.
async function push(env, message) {
  try {
    const headers = { "content-type": "application/json" };
    if (env.NTFY_TOKEN && env.NTFY_TOKEN!=="none") headers.authorization = "Bearer " + env.NTFY_TOKEN;
    const r = await fetch(env.NTFY_SERVER + "/", {
      method: "POST", body: JSON.stringify(message), redirect: "manual",
      headers, signal: AbortSignal.timeout(5000)
    });
    if (!r.ok) {
      await r.body?.cancel();
      return { state: "rejected", status: r.status, retry: r.status >= 500 };
    }
    const response = await r.json();
    if (response.event === "message" && response.topic === message.topic && response.id)
      return { state: "accepted", status: r.status };
    return { state: "unknown", status: r.status };
  } catch { return { state: "unknown", retry: true }; }
}

export class Desk extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.days = retention(env);
    this.revision = uid();
    this.lastTest = new Map();
    ctx.blockConcurrencyWhile(async () => {
      const hash = await sign(env, "code|" + env.OWNER_CODE);
      this.next = await ctx.storage.getAlarm();
      ctx.storage.transactionSync(() => {
        this.migrate();
        const old = this.officer("owner");
        if (!old) {
          this.exec("INSERT INTO officers (id, name, code, channel, lead, ownerSeed) VALUES ('owner', ?, ?, '', 1, ?)", env.OWNER_NAME, hash, env.OWNER_CHANNEL);
        } else if (old.code !== hash || old.name !== env.OWNER_NAME || old.ownerSeed !== env.OWNER_CHANNEL) {
          if (old.ownerSeed!==env.OWNER_CHANNEL) {
            // Switching from account topics to device topics (or rotating
            // the site seed) requires every phone to subscribe again.
            for (const o of this.onDuty()) this.end(this.officer(o.id),"Phone channels changed",old);
            this.exec("DELETE FROM tests");
            this.exec("UPDATE officers SET ver=ver+1 WHERE id!='owner'");
          } else this.end(old, "Owner settings changed");
          this.exec("UPDATE officers SET name=?, ownerSeed=?, code=?, ver=ver+1 WHERE id='owner'", env.OWNER_NAME, env.OWNER_CHANNEL, hash);
        }
      });
      await this.schedule(now() + 1800);
    });
  }
  exec(query, ...args) { return this.sql.exec(query, ...args); }
  one(query, ...args) { return this.exec(query, ...args).toArray()[0]; }
  touch() { this.revision = uid(); }
  migrate() {
    this.exec(`CREATE TABLE IF NOT EXISTS rings (visit TEXT PRIMARY KEY, sign TEXT, place TEXT, phone TEXT, at INTEGER,
      reply INTEGER, answered INTEGER, officer TEXT, kind INTEGER, name TEXT, company TEXT, unit TEXT, edits INTEGER DEFAULT 0)`);
    this.exec(`CREATE TABLE IF NOT EXISTS officers (id TEXT PRIMARY KEY, name TEXT, code TEXT, channel TEXT,
      until INTEGER DEFAULT 0, lead INTEGER DEFAULT 0, ver INTEGER DEFAULT 1)`);
    this.exec("CREATE TABLE IF NOT EXISTS tests (id TEXT PRIMARY KEY, ver INTEGER, device TEXT, due INTEGER)");
    this.exec("CREATE TABLE IF NOT EXISTS misses (who TEXT, at INTEGER)");
    this.exec(`CREATE TABLE IF NOT EXISTS shifts (id TEXT PRIMARY KEY, officer TEXT, name TEXT,
      started INTEGER, expires INTEGER, ended INTEGER, reason TEXT, endedBy TEXT)`);
    this.exec(`CREATE TABLE IF NOT EXISTS activity (seq INTEGER PRIMARY KEY, ref TEXT, at INTEGER, action TEXT,
      actor TEXT, actorId TEXT, shift TEXT, info TEXT)`);
    // Add columns in place. A v1 record never gets a made-up duty roster or dispatch result.
    const add = (table, columns) => {
      const known = new Set(this.exec("PRAGMA table_info(" + table + ")").toArray().map(c => c.name));
      for (const [k, type] of Object.entries(columns))
        if (!known.has(k)) this.exec("ALTER TABLE " + table + " ADD COLUMN " + k + " " + type);
    };
    add("officers", { shift: "TEXT", ownerSeed:"TEXT" });
    add("rings", { ref:"TEXT", localday:"TEXT", requestKey:"TEXT", outcome:"TEXT DEFAULT 'legacy'",
      hold:"INTEGER DEFAULT 0", closed:"INTEGER", arrived:"INTEGER", reminder:"INTEGER", origin:"TEXT" });
    for (const stmt of [
      "CREATE UNIQUE INDEX IF NOT EXISTS by_ref ON rings(ref)",
      "CREATE UNIQUE INDEX IF NOT EXISTS by_request ON rings(sign,requestKey)",
      "CREATE INDEX IF NOT EXISTS by_date ON rings(at DESC,ref DESC)",
      "CREATE INDEX IF NOT EXISTS by_localday ON rings(localday,at DESC,ref DESC)",
      "CREATE INDEX IF NOT EXISTS by_phone ON rings(phone,at) WHERE phone IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS by_sign ON rings(sign,at)",
      "CREATE INDEX IF NOT EXISTS by_reminder ON rings(reminder) WHERE reminder IS NOT NULL",
      "CREATE INDEX IF NOT EXISTS history ON activity(ref,seq)",
      "CREATE INDEX IF NOT EXISTS by_start ON shifts(started DESC,id DESC)",
      "CREATE INDEX IF NOT EXISTS by_miss ON misses(who,at)"
    ]) this.exec(stmt);
    for (const row of this.exec("SELECT visit, at FROM rings WHERE ref IS NULL").toArray())
      this.exec("UPDATE rings SET ref=?, localday=? WHERE visit=?", reference(), day.format(row.at * 1000), row.visit);
    // Import v1 shift timestamps before ending old account-based routing.
    for (const o of this.exec("SELECT * FROM officers WHERE shift IS NULL AND until>?", now()).toArray())
      this.start(o, o.until - SHIFT_S);
  }
  officer(id) { return this.one("SELECT * FROM officers WHERE id=?", id); }
  onDuty() { return this.exec("SELECT id,name,shift,channel FROM officers WHERE until>? AND shift IS NOT NULL", now()).toArray(); }
  start(o, t = now(), channel = o.channel) {
    const id = uid().slice(0,12);
    this.exec("INSERT INTO shifts (id,officer,name,started,expires) VALUES (?,?,?,?,?)", id,o.id,o.name,t,t+SHIFT_S);
    this.exec("UPDATE officers SET shift=?,until=?,channel=? WHERE id=?", id,t+SHIFT_S,channel,o.id);
    this.touch();
  }
  end(o, reason, actor = o) {
    if (!o.shift) return;
    const expired = o.until <= now();
    this.exec("UPDATE shifts SET ended=?,reason=?,endedBy=? WHERE id=? AND ended IS NULL",
      expired ? o.until : now(), expired ? "Automatic expiry" : reason, expired ? "System" : actor.name, o.shift);
    this.exec("UPDATE officers SET shift=NULL,until=0,channel='' WHERE id=?", o.id);
    this.touch();
  }
  expire() {
    for (const o of this.exec("SELECT * FROM officers WHERE shift IS NOT NULL AND until<=?", now()).toArray()) this.end(o, "Automatic expiry");
  }
  event(ref, action, o = null, info = "") {
    this.exec("INSERT INTO activity (ref,at,action,actor,actorId,shift,info) VALUES (?,?,?,?,?,?,?)",
      ref,now(),action,o?.name ?? "",o?.id ?? "",o?.shift ?? "",info);
    this.touch();
  }
  async schedule(when) {
    const due = when * 1000;
    if (this.next == null || this.next > due) {
      this.next = due;
      await this.ctx.storage.setAlarm(due);
    }
  }
  async alarm() {
    this.next = null;
    const t = now(), cutoff = t - this.days*86400;
    this.expire();
    this.exec("DELETE FROM misses WHERE at<=?", t-LIMITS.signIn.seconds);
    this.exec("UPDATE rings SET phone=NULL WHERE phone IS NOT NULL AND at<=?", t-3600);
    const due = this.exec("SELECT ref FROM rings WHERE at<=? AND hold=0 LIMIT 100",cutoff).toArray();
    if (due.length) {
      this.ctx.storage.transactionSync(() => {
        for (const row of due) {
          this.exec("DELETE FROM activity WHERE ref=?",row.ref);
          this.exec("DELETE FROM rings WHERE ref=?",row.ref);
        }
      });
      this.touch();
    }
    if (this.exec("DELETE FROM shifts WHERE ended<=?",cutoff).rowsWritten) this.touch();
    // One due call per invocation keeps outbound work bounded. Set the next
    // alarm before doing network I/O so new arrivals cannot postpone cleanup.
    const row = this.one("SELECT * FROM rings WHERE reminder<=? ORDER BY reminder LIMIT 1", t);
    let targets = [];
    if (row) {
      this.exec("UPDATE rings SET reminder=NULL WHERE ref=?",row.ref);
      if (!row.answered && !row.closed && t < row.at + REPLY_WINDOW_S) {
        targets = this.onDuty();
        this.event(row.ref, "No acknowledgment", null, targets.length ? "Reminder requested" : "No one on duty for reminder");
        for (const o of targets) this.event(row.ref,"Reminder assigned",o);
      }
    }
    const test = this.one("SELECT * FROM tests WHERE due<=? ORDER BY due LIMIT 1", t);
    if (test) this.exec("DELETE FROM tests WHERE id=?",test.id);
    const next = this.one("SELECT min(due) AS t FROM (SELECT reminder AS due FROM rings WHERE reminder IS NOT NULL UNION ALL SELECT due FROM tests)").t;
    await this.schedule(Math.min(t+(due.length===100 ? 2 : 1800), Math.max(t+1, next ?? t+1800)));
    const work = [];
    if (targets.length) work.push(this.dispatch(row,targets,true));
    if (test && this.officer(test.id)?.ver===test.ver && t-test.due<60) work.push(this.testPush(test.device));
    await Promise.all(work);
  }
  async dispatch(row, officers, reminder = false) {
    const results = await Promise.all(officers.map(async o => {
      for (let i=1; i<=2; i++) {
        const active = this.officer(o.id);
        const call = this.one("SELECT answered,closed FROM rings WHERE ref=?",row.ref);
        if (!active || active.shift!==o.shift || active.until<=now() || !call || call.answered || call.closed) {
          this.event(row.ref, "Dispatch cancelled",o,"Call answered or closed, or shift changed");
          return "cancelled";
        }
        const action = reminder ? "Reminder" : "Alert";
        this.event(row.ref,action + " attempt " + i,o);
        const result = await push(this.env, {
          topic:o.channel, title: (reminder ? "Still waiting · " : "") + row.place,
          message: row.place + " · " + row.ref + " · Open the desk to respond.", priority:5, tags:["bell"],
          click: row.origin + "/desk#"+row.ref
        });
        this.event(row.ref, action + " · " + resultNames[result.state], o, result.status ? "HTTP "+result.status : "No response");
        if (!result.retry || i===2) return result.state;
      }
    }));
    const accepted = results.filter(x => x==="accepted").length;
    const outcome = accepted === results.length ? "accepted" : accepted ? "partial" : results.includes("unknown") ? "unknown"
      : results.includes("rejected") ? "rejected" : "cancelled";
    if (!reminder) { this.exec("UPDATE rings SET outcome=? WHERE ref=?",outcome,row.ref); this.touch(); }
    return outcome;
  }
  async ring(signId,place,origin,phone,key) {
    const t = now();
    const existing = this.one("SELECT visit,outcome FROM rings WHERE sign=? AND requestKey=?", signId,key);
    if (existing) return existing;
    const limited = (limit, column, value) =>
      this.one("SELECT COUNT(*) AS n FROM rings WHERE at>? AND "+column+"=?", t-limit.seconds,value).n >= limit.count;
    if (limited(LIMITS.perPhone,"phone",phone) || limited(LIMITS.perSignBurst,"sign",signId) || limited(LIMITS.perSignHour,"sign",signId))
      return err("busy",429);
    const officers = this.onDuty(), ref = reference(), visit = uid();
    const outcome = officers.length ? "scheduled" : "off";
    this.ctx.storage.transactionSync(() => {
      this.exec(`INSERT INTO rings (visit,sign,place,phone,at,localday,requestKey,ref,outcome,reminder,origin)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`,visit,signId,place,phone,t,day.format(t*1000),key,ref,outcome,officers.length ? t+REMIND_S : null,origin);
      this.event(ref,"Received", null,officers.length ? place : "No officer on duty");
      for (const o of officers) this.event(ref,"On duty at request",o);
    });
    if (!officers.length) return {visit,outcome};
    await this.schedule(t+REMIND_S);
    return {visit,outcome:await this.dispatch({ref,origin,place},officers)};
  }
  details(signId,visit,d) {
    const row = this.one("SELECT ref,edits,kind,name,company,unit FROM rings WHERE visit=? AND sign=? AND at>? AND closed IS NULL",
      visit,signId,now()-REPLY_WINDOW_S);
    if (!row) return err("expired",410);
    if (["name","unit","kind","company"].every(k=>d[k]===row[k])) return {ok:true};
    if (row.edits>=5) return err("expired",410);
    this.exec("UPDATE rings SET kind=?,name=?,company=?,unit=?,edits=edits+1 WHERE visit=?",d.kind,d.name,d.company,d.unit,visit);
    this.event(row.ref,"Self-reported details",null,JSON.stringify(d));
    return {ok:true};
  }
  reply(signId,visit) {
    return this.one("SELECT reply,outcome,closed IS NOT NULL AS closed FROM rings WHERE visit=? AND sign=? AND at>?",
      visit,signId,now()-REPLY_WINDOW_S) || err("expired",410);
  }

  testPush(device) {
    const time = new Date().toLocaleTimeString("en-US",{timeZone:ZONE,hourCycle:"h23"});
    return push(this.env,{topic:device,title:"Security · TEST",message:"Test sent at "+time+" Eastern. Check the sound and time.",priority:5,tags:["bell"]});
  }
  login(hash,who) {
    const count = this.one("SELECT count(*) AS n FROM misses WHERE who=? AND at>?",who,now()-LIMITS.signIn.seconds);
    if (count.n>=LIMITS.signIn.count) return err("wait",429);
    const o = this.one("SELECT id,ver FROM officers WHERE code=?",hash);
    if (o) return o;
    this.exec("INSERT INTO misses (who,at) VALUES (?,?)",who,now());
    return err("wrong",401);
  }
  history(ref) {
    return this.exec("SELECT at,action,actor,actorId,shift,info FROM activity WHERE ref=? ORDER BY seq",ref).toArray();
  }
  allowed(me,r) {
    if (!r || (!r.hold && r.at<=now()-this.days*86400)) return false;
    return me.lead || (me.shift && r.at>now()-SHIFT_S &&
      (!r.closed || this.one("SELECT 1 FROM activity WHERE ref=? AND shift=?",r.ref,me.shift)));
  }
  records(me,b,exporting=false) {
    const shifts = b.mode === "shifts";
    if (!me.lead && (shifts || exporting)) return err("supervisors only",403);
    if (!me.lead && !me.shift) return {entries:[]};
    const col = shifts ? "started" : "at", id = shifts ? "id" : "ref";
    const cond = [], args = [];
    const where = (q,...params) => {cond.push(q);args.push(...params);};
    const cutoff = now()-this.days*86400;
    if (shifts) where("(ended IS NULL OR ended>?)",cutoff);
    else {
      where("(at>? OR hold=1)",cutoff);
      if (!me.lead) where("at>? AND (closed IS NULL OR EXISTS(SELECT 1 FROM activity a WHERE a.ref=rings.ref AND a.shift=?))",now()-SHIFT_S,me.shift);
      if (b.mode==="open") where("closed IS NULL");
      if (b.mode==="missed") where("answered IS NULL");
      if (b.mode==="held") where("hold=1");
      if (b.day && /^\d{4}-\d{2}-\d{2}$/.test(b.day)) where("localday=?",b.day);
      if (b.focus && /^QR-[A-F0-9]{12}$/.test(b.focus)) where("ref=?",b.focus);
    }
    const q = line(b.q,60).toLowerCase();
    if (q) {
      if (shifts) where("instr(lower(name||' '||id||' '||officer),?)>0",q);
      else where(`(instr(lower(ref||' '||place||' '||coalesce(name,'')||' '||coalesce(unit,'')||' '||coalesce(company,'')||' '||coalesce(officer,'')),?)>0
        OR EXISTS (SELECT 1 FROM activity a WHERE a.ref=rings.ref AND instr(lower(a.actor||' '||a.shift||' '||a.actorId),?)>0))`,q,q);
    }
    if (Array.isArray(b.cursor) && Number.isSafeInteger(b.cursor[0]) && typeof b.cursor[1]==="string")
      where("("+col+","+id+") < (?,?)",b.cursor[0],b.cursor[1]);
    const entries = this.exec("SELECT "+(shifts ? "* FROM shifts" : fields+" FROM rings")+" WHERE "+cond.join(" AND ")+
      " ORDER BY "+col+" DESC,"+id+" DESC LIMIT ?", ...args,BATCH+1).toArray();
    const more = entries.length>BATCH;
    if (more) entries.pop();
    const last = entries.at(-1);
    if (!shifts) for (const e of entries) e.history = this.history(e.ref);
    return {entries,next:more ? [last[col],last[id]] : null};
  }
  logAction(me,b) {
    const ref = line(b.ref,20), r = this.one("SELECT "+fields+" FROM rings WHERE ref=?",ref);
    if (!this.allowed(me,r)) return err("unavailable",404);
    if (b.action==="hold" || b.action==="release") {
      if (!me.lead) return err("supervisors only",403);
      const hold = b.action==="hold" ? 1 : 0;
      if (hold!==r.hold) {
        this.exec("UPDATE rings SET hold=? WHERE ref=?",hold,ref);
        this.event(ref,hold ? "Preservation hold" : "Hold released",me);
      }
      return {ok:true};
    }
    if (!me.shift) return err("Start a shift first",403);
    const t = now();
    if (b.action==="answer" && Number.isInteger(b.reply) && REPLIES[b.reply]) {
      if (r.answered) return err("Already answered by "+r.officer,409);
      if (r.closed || t>=r.at+REPLY_WINDOW_S || r.outcome==="off") return err("Reply window closed",410);
      this.exec("UPDATE rings SET reply=?,answered=?,officer=?,reminder=NULL WHERE ref=?",b.reply,t,me.name,ref);
      this.event(ref,"Acknowledged",me,REPLIES[b.reply]);
    } else if (b.action==="arrive" && !r.arrived && !r.closed) {
      this.exec("UPDATE rings SET arrived=? WHERE ref=?",t,ref);
      this.event(ref,"Arrival recorded",me);
    } else if (b.action==="close" && !r.closed) {
      const note = line(b.note,300);
      if (!note) return err("Enter a disposition");
      this.exec("UPDATE rings SET closed=?,reminder=NULL WHERE ref=?",t,ref);
      this.event(ref,"Closed",me,note);
    } else if (b.action==="note" && line(b.note,300)) {
      if (this.one("SELECT count(*) AS n FROM activity WHERE ref=? AND action='Note'",ref).n>=30) return err("Note limit reached");
      this.event(ref,"Note",me,line(b.note,300));
    } else return err("Action unavailable",409);
    return {ok:true};
  }

  // Re-check role, session and shift immediately before each mutation.
  async api(session, device, op, b) {
    this.expire();
    const me = this.officer(session.id);
    if (!me || me.ver!==session.ver) return err("signed out",401);
    if (op==="state") {
      if (b.revision===this.revision && b.viewer===me.id && b.here===(me.channel===device)) return {same:true,clock:now()};
      const all = this.exec("SELECT id,name,until,lead FROM officers ORDER BY lead DESC,name").toArray();
      const waiting=me.shift ? this.exec("SELECT ref,place,at FROM rings WHERE at>? AND answered IS NULL AND closed IS NULL AND outcome!='off' ORDER BY at DESC LIMIT 6",now()-REPLY_WINDOW_S).toArray() : [];
      return {revision:this.revision,clock:now(),days:this.days,waiting,
        me:{id:me.id,name:me.name,until:me.until,lead:!!me.lead,channel:device,here:me.channel===device,shift:me.shift},
        others:all.filter(o=>o.until>now() && o.id!==me.id).map(o=>o.name),
        officers:me.lead ? all : undefined, ...this.records(me,b)};
    }
    if (b.viewer!==me.id) return err("Account changed. Reload this page.",409);
    if (op==="export") return this.records(me,b,true);
    if (op==="action") return this.logAction(me,b);
    if (op==="sign-out") {
      this.end(me,"Signed out");
      this.exec("UPDATE officers SET ver=ver+1 WHERE id=?",me.id);
      this.touch();
      return {ok:true};
    }
    if (op==="duty" && typeof b.on==="boolean") {
      if (!b.on) this.end(me,"Ended shift");
      else {
        const all = this.onDuty();
        if (b.alone!==true && !me.shift && all.length>=MAX_ON_DUTY) return err("Six officers already on duty",409);
        for (const other of all) if (other.id!==me.id && (b.alone===true || other.channel===device))
          this.end(this.officer(other.id),"Taken over",me);
        if (me.shift && me.channel!==device) this.end(me,"Changed phone");
        if (!me.shift || me.channel!==device) this.start(me,now(),device);
      }
      return {ok:true};
    }
    if (op==="test") {
      if ((this.lastTest.get(me.id)||0)>now()-10) return err("Wait 10 seconds",429);
      this.lastTest.set(me.id,now());
      if (b.delay===true) {
        const due = now()+10;
        this.exec("INSERT OR REPLACE INTO tests (id,ver,device,due) VALUES (?,?,?,?)",me.id,me.ver,device,due);
        await this.schedule(due);
        return {ok:true,queued:true};
      }
      const result = await this.testPush(device);
      return {ok:result.state==="accepted"};
    }
    if (!me.lead) return err("supervisors only",403);
    if (op==="remove-officer" || op==="reset-officer") {
      const o = this.officer(line(b.id,20));
      if (!o || o.id==="owner" || me.id===o.id) return err("Account unavailable",403);
      this.end(o,op==="remove-officer" ? "Removed" : "Code reset",me);
      if (op==="remove-officer") this.exec("DELETE FROM officers WHERE id=?",o.id);
      else this.exec("UPDATE officers SET ver=ver+1,code=? WHERE id=?",b.hash,o.id);
    } else if (op==="add-officer") {
      const name = line(b.name,40);
      if (!name) return err("Enter a name");
      if (this.one("SELECT COUNT(*) AS n FROM officers").n >= MAX_OFFICERS) return err("Account limit reached",409);
      if (this.one("SELECT id FROM officers WHERE lower(name)=lower(?)",name)) return err("Name already used",409);
      this.exec("INSERT INTO officers (id,name,code,channel,lead) VALUES (?,?,?,'',?)", uid().slice(0,12),name,b.hash,b.lead===true?1:0);
    } else return err("Unknown command",404);
    this.touch();
    return {ok:true};
  }
}

const DEVICE="__Host-bell";
function deviceSeed(request) {
  return /(?:^|;\s*)__Host-bell=([a-f0-9]{32})(?:;|$)/.exec(request.headers.get("cookie") || "")?.[1];
}
const asJson = v => json(v, v.status || 200);
export default {
  async fetch(request,env,ctx) {
    const url = new URL(request.url), method=request.method;
    const [,kind,key="",extra="",more] = url.pathname.split("/");
    const nothing = () => page(VISITOR,{state:"unknown"},404);
    if (more!==undefined || !["GET","POST"].includes(method)) return nothing();
    if (method==="POST" && request.headers.get("origin")!==url.origin) return json({error:"blocked"},403);
    const get = method==="GET";
    if (kind==="desk" && !extra) {
      const seed = deviceSeed(request);
      if (get && !key) {
        const r=page(DESK,{replies:REPLIES,kinds:KINDS,server:new URL(env.NTFY_SERVER).host,zone:ZONE});
        r.headers.append("set-cookie",DEVICE+"="+(seed||uid())+"; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000");
        return r;
      }
      // A cross-site notification tap can omit Strict cookies on the first
      // navigation. Wait until the same-origin POST before reading the session.
      if (get) return nothing();
      const b=await readJson(request);
      if (!b) return json({error:"Invalid request"},400);
      if (!seed) return json({error:"Allow cookies and reopen the desk"},403);
      if (key==="sign-in") {
        const value=String(b.code||"").replace(/[^A-Za-z0-9]/g,"");
        const o=await desk(env).login(await sign(env,"code|"+value),await phoneId(env,request));
        if (o.error) return asJson(o);
        const r=json({ok:true});
        r.headers.append("set-cookie",await officerCookie(env,o,b.keep===true));
        return r;
      }
      const session=await signedIn(env,request);
      if (!session) return json({error:"signed out"},401);
      const device="bell-"+(await sign(env,"device|"+env.OWNER_CHANNEL+"|"+seed)).slice(0,32);
      let code;
      if (["add-officer","reset-officer"].includes(key)) {
        code=random(12);
        b.hash=await sign(env,"code|"+code);
      }
      const data=await desk(env).api(session,device,key,b);
      if (code && data.ok) data.code=code.replace(/(.{4})(?=.)/g,"$1-");
      const r=asJson(data);
      if (key==="sign-out" && data.ok)
        r.headers.append("set-cookie",COOKIE+"=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0");
      return r;
    }
    if (!["d","ring","details","reply"].includes(kind)) return nothing();
    const door=findDoor(env,key);
    if (!door) return kind==="d" ? nothing() : json({error:"inactive"},404);
    if (kind==="d" && get && !extra) return page(VISITOR,{state:"ready",name:door.name,code:door.code,
      replies:REPLIES,days:retention(env),call:env.BACKUP_PHONE==="none"?"":env.BACKUP_PHONE||""});
    const id=await signId(env,door.code);
    if (kind==="ring" && !get && !extra) {
      const b=await readJson(request);
      if (typeof b?.id!=="string" || !VISIT.test(b.id)) return json({error:"invalid request"},400);
      const delivery=desk(env).ring(id,door.name,url.origin,await phoneId(env,request),String(b.id));
      ctx.waitUntil(delivery.then(() => {}));
      return asJson(await delivery);
    }
    if (!VISIT.test(extra)) return nothing();
    if (kind==="reply" && get) return asJson(await desk(env).reply(id,extra));
    if (kind==="details" && !get) {
      const b=await readJson(request);
      if (!b || !Number.isInteger(b.kind) || !KINDS[b.kind] || !line(b.name,60)) return json({error:"details"},400);
      return asJson(await desk(env).details(id,extra,{kind:b.kind,name:line(b.name,60),company:[1,2].includes(b.kind)?line(b.company,60):"",unit:line(b.unit,12)}));
    }
    return nothing();
  }
};
