// Personal timed Bluesky posts on Cloudflare Workers.
// Bindings: DB (D1), IMG (KV). Secrets: BSKY_HANDLE, BSKY_APP_PASSWORD, ADMIN_PASSWORD (24+ characters).
import * as bs from "./bluesky.js";
import { loginPage, appPage, setupPage, MANIFEST } from "./page.js";
import { ICON } from "./icon.js";

const MIN = 60_000, DAY = 86_400_000;
const LATE = 60 * MIN, STALE = 20 * MIN, SESSION = 30 * DAY, LOCK = 15 * MIN, TRIES = 5;
const LABELS = ["", "sexual", "nudity", "porn"];
const KEY = /^img:\d{13}:[0-9a-f-]{36}$/;
const enc = new TextEncoder();

class Bad extends Error { constructor(msg, status = 400) { super(msg); this.status = status; } }

// ---------- storage ----------
let ready;
const db = (env) => (ready ??= env.DB.batch([
  env.DB.prepare(`CREATE TABLE IF NOT EXISTS posts (id TEXT PRIMARY KEY, status TEXT NOT NULL, scheduled_at INTEGER,
    body TEXT NOT NULL, more TEXT NOT NULL, label TEXT NOT NULL, images TEXT NOT NULL, error TEXT, post_uri TEXT,
    claimed_at INTEGER, posted_at INTEGER, created_at INTEGER NOT NULL)`),
  // without this, the every-minute check reads every old post and slowly eats the free daily reads
  env.DB.prepare("CREATE INDEX IF NOT EXISTS posts_due ON posts (status, scheduled_at)"),
  env.DB.prepare("CREATE TABLE IF NOT EXISTS fails (ip TEXT PRIMARY KEY, n INTEGER NOT NULL, until INTEGER NOT NULL)"),
]).catch((e) => { ready = undefined; throw e; })).then(() => env.DB);

const run = async (env, sql, ...args) => (await db(env)).prepare(sql).bind(...args).run();
const all = async (env, sql, ...args) => (await run(env, sql, ...args)).results;

// ---------- login ----------
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
async function hmac(env, text) {
  const k = await crypto.subtle.importKey("raw", enc.encode("session:" + env.ADMIN_PASSWORD), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return hex(await crypto.subtle.sign("HMAC", k, enc.encode(text)));
}
function same(a, b) {  // constant time for equal-length strings
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}
async function signedIn(req, env) {
  const m = /(?:^|;\s*)__Host-s=(\d{13})\.([0-9a-f]{64})(?:;|$)/.exec(req.headers.get("cookie") ?? "");
  return !!m && +m[1] > Date.now() && same(m[2], await hmac(env, m[1]));
}
const cookie = (value, age) => `__Host-s=${value}; Path=/; Max-Age=${age}; HttpOnly; Secure; SameSite=Strict`;

async function doLogin(req, env) {
  const ip = req.headers.get("cf-connecting-ip") ?? "?", now = Date.now();
  // count the try first, in one statement, so parallel tries cannot slip past the limit
  const [f] = await all(env, `INSERT INTO fails VALUES (?1, 1, ?2) ON CONFLICT(ip) DO UPDATE SET
    n = CASE WHEN until < ?3 THEN 1 ELSE n + 1 END, until = CASE WHEN n >= ?4 AND until >= ?3 THEN until ELSE ?2 END
    RETURNING n`, ip, now + LOCK, now, TRIES);
  if (f.n > TRIES) throw new Bad("続けて間違えたので、15分ほど待ってからやり直してください", 429);
  const { password } = await json(req);
  if (typeof password !== "string" || !same(await hmac(env, "login:" + password), await hmac(env, "login:" + env.ADMIN_PASSWORD)))
    throw new Bad("パスワードが違います", 401);
  await run(env, "DELETE FROM fails WHERE ip = ? OR until < ?", ip, now);
  const exp = String(now + SESSION);
  return reply({ ok: true }, 200, { "set-cookie": cookie(`${exp}.${await hmac(env, exp)}`, SESSION / 1000) });
}

// ---------- drafts ----------
async function json(req) {
  if (+(req.headers.get("content-length") ?? 0) > 200_000) throw new Bad("大きすぎます", 413);
  try { const v = await req.json(); if (v && typeof v === "object") return v; } catch { /* below */ }
  throw new Bad("送信の形式が違います");
}

function clean(p) {
  const s = (v) => (typeof v === "string" ? v.replace(/\r\n/g, "\n").trim() : "");
  const m = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(p.when) ? Date.parse(p.when + ":00+09:00") : NaN;
  const images = Array.isArray(p.images) ? p.images : [];
  if (images.length > 4) throw new Bad("画像は4枚までです");
  if (s(p.body).length + s(p.more).length > 20_000) throw new Bad("文章が長すぎます");  // keeps counting cheap
  return {
    scheduled_at: Number.isNaN(m) ? null : m, body: s(p.body), more: s(p.more),
    label: LABELS.includes(p.label) ? p.label : "",
    images: images.map((i) => {
      if (!KEY.test(i?.key)) throw new Bad("画像の番号が違います");
      const n = (v) => (Number.isInteger(v) && v > 0 && v < 20_000 ? v : 1);
      return { key: i.key, alt: s(i.alt), w: n(i.w), h: n(i.h) };
    }),
  };
}

export function problems(d, now = Date.now()) {
  const out = [];
  if (!d.body && !d.images.length) out.push("本文か画像を入れてください");
  if (bs.length(d.body) > bs.MAX_TEXT) out.push(`本文は${bs.MAX_TEXT}文字までです`);
  if (bs.splitText(d.more).length > bs.MAX_REPLIES) out.push(`続きは返信${bs.MAX_REPLIES}件分までです`);
  d.images.forEach((i, n) => { if (i.alt.length > bs.MAX_ALT) out.push(`画像${n + 1}のALTは${bs.MAX_ALT}文字までです`); });
  if (!d.scheduled_at) out.push("投稿日時を決めてください");
  else if (d.scheduled_at <= now) out.push("投稿日時が過ぎています");
  return out;
}

async function save(req, env) {
  const p = await json(req), d = clean(p);
  if (!d.body && !d.images.length) throw new Bad("本文か画像を入れてください");
  const probs = p.approve === true ? problems(d) : [];
  const status = p.approve === true && !probs.length ? "approved" : "draft";
  const vals = [status, d.scheduled_at, d.body, d.more, d.label, JSON.stringify(d.images)];
  let id = p.id;
  if (id) {
    // any edit replaces the approval; a post that is being sent or already out cannot be changed
    // an approval counts only for exactly what is stored, so an old screen cannot undo a newer edit
    const seen = p.approve === true;
    const r = await run(env, `UPDATE posts SET status=?, scheduled_at=?, body=?, more=?, label=?, images=?, error=NULL
      WHERE id=? AND status IN ('draft','approved','failed')${seen ? " AND scheduled_at IS ? AND body=? AND more=? AND label=? AND images=?" : ""}`,
      ...vals, String(id), ...(seen ? vals.slice(1) : []));
    if (!r.meta.changes) throw new Bad(seen ? "内容が変わっています。画面を開き直して、確認してから承認してください" : "もう投稿が始まっているか、削除されています", 409);
  } else {
    id = crypto.randomUUID();
    await run(env, `INSERT INTO posts (status, scheduled_at, body, more, label, images, id, created_at)
      VALUES (?,?,?,?,?,?,?,?)`, ...vals, id, Date.now());
  }
  return reply({ id, status, problems: probs });
}

async function act(req, env) {
  const { id, action } = await json(req);
  const sql = {
    unapprove: "UPDATE posts SET status='draft' WHERE id=? AND status='approved'",
    delete: "DELETE FROM posts WHERE id=? AND status<>'posting'",  // pictures go in the daily cleanup
  }[action];
  if (!sql) throw new Bad("操作が違います");
  if (!(await run(env, sql, String(id))).meta.changes) throw new Bad("今はその操作ができません。開き直してください", 409);
  return reply({ ok: true });
}

async function addImage(req, env) {
  const size = +(req.headers.get("content-length") ?? NaN);
  if (!(size > 0 && size <= bs.MAX_IMAGE)) throw new Bad("画像が大きすぎます", 413);
  const buf = await req.arrayBuffer(), b = new Uint8Array(buf);
  if (buf.byteLength > bs.MAX_IMAGE || b[0] !== 0xff || b[1] !== 0xd8 || b[2] !== 0xff) throw new Bad("画像を読めませんでした");
  const key = `img:${Date.now()}:${crypto.randomUUID()}`;
  await env.IMG.put(key, buf);
  return reply({ key });
}

// ---------- posting (cron) ----------
export async function postDue(env, now = Date.now()) {
  await run(env, `UPDATE posts SET status='uncertain', error='投稿の途中で止まりました。Blueskyで確認してください'
    WHERE status='posting' AND claimed_at < ?`, now - STALE);
  await run(env, `UPDATE posts SET status='failed', error=coalesce(error || ' / ', '') || '予定から1時間以上過ぎたので投稿しませんでした'
    WHERE status='approved' AND scheduled_at < ?`, now - LATE);
  // One post per run keeps us inside the free limits. The claim is one statement: only one run can win it.
  const [d] = await all(env, `UPDATE posts SET status='posting', claimed_at=?1, error=NULL WHERE status='approved' AND id =
    (SELECT id FROM posts WHERE status='approved' AND scheduled_at <= ?1 ORDER BY scheduled_at LIMIT 1) RETURNING *`, now);
  if (!d) return null;
  const images = JSON.parse(d.images), sent = [], label = d.label;
  let trying = false;
  const finish = (status, error) => run(env, "UPDATE posts SET status=?, error=?, posted_at=? WHERE id=? AND status='posting'",
    status, error, status === "posted" ? Date.now() : null, d.id);
  try {
    const me = await bs.login(handle(env), appPassword(env));
    const items = [];
    for (const i of images) {
      const bytes = await env.IMG.get(i.key, "arrayBuffer");
      if (!bytes) throw new bs.Transient("画像の保存場所から読めませんでした");
      items.push({ alt: i.alt, image: await me.upload(bytes), aspectRatio: { width: i.w, height: i.h } });
    }
    trying = true;
    sent.push(await me.create(bs.record(d.body, { label, embed: items.length ? { $type: "app.bsky.embed.images", images: items } : null })));
    await run(env, "UPDATE posts SET post_uri=? WHERE id=?", sent[0].uri, d.id);
    for (const t of bs.splitText(d.more))
      sent.push(await me.create(bs.record(t, { label, reply: { root: sent[0], parent: sent.at(-1) } })));
  } catch (e) {
    const msg = String(e?.message ?? e).slice(0, 300);
    if (sent.length) await finish("uncertain", `本文は投稿済み。続きの返信が${sent.length - 1}件のところで止まりました: ${msg}`);
    else if (trying && !(e instanceof bs.Rejected)) await finish("uncertain", `投稿されたか分かりません。Blueskyで確認してください: ${msg}`);
    else await finish(e instanceof bs.Transient ? "approved" : "failed", msg);  // approved = try again next minute
    return d.id;
  }
  await finish("posted", null);
  for (const i of images) await env.IMG.delete(i.key).catch(() => {});  // the daily cleanup catches leftovers
  return d.id;
}

/** Remove pictures no draft uses any more (a day old at least, so an open editor is not disturbed). */
export async function cleanup(env, now = Date.now()) {
  const used = new Set((await all(env, "SELECT images FROM posts WHERE status<>'posted'")).flatMap((r) => JSON.parse(r.images).map((i) => i.key)));
  const old = [];
  let cursor;
  do {
    const page = await env.IMG.list({ prefix: "img:", limit: 1000, cursor });
    old.push(...page.keys.map((k) => k.name).filter((k) => !used.has(k) && +k.split(":")[1] < now - DAY));
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor && old.length < 40);
  for (const k of old.slice(0, 40)) await env.IMG.delete(k);
  return Math.min(old.length, 40);
}

// ---------- web ----------
const handle = (env) => String(env.BSKY_HANDLE ?? "").trim().replace(/^@/, "").toLowerCase();
const appPassword = (env) => String(env.BSKY_APP_PASSWORD ?? "").trim();
export const notReady = (env) => [
  !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(handle(env)) && "BSKY_HANDLE（Blueskyのハンドル。例: example.bsky.social）",
  !bs.APP_PASSWORD.test(appPassword(env)) && "BSKY_APP_PASSWORD（xxxx-xxxx-xxxx-xxxx の形のアプリパスワード。普段のパスワードは使えません）",
  (env.ADMIN_PASSWORD ?? "").length < 24 && "ADMIN_PASSWORD（このページ用の、24文字以上のパスワード）",
].filter(Boolean);
/** Log in to Bluesky without posting, so a typing mistake shows up before the first post. */
async function check(env) {
  try { await bs.login(handle(env), appPassword(env)); }
  catch (e) {
    throw new Bad(e instanceof bs.Transient ? "Blueskyと通信できませんでした。少し待ってやり直してください"
      : "Blueskyに入れませんでした。ハンドルとアプリパスワードを確認してください", 502);
  }
  return reply({ ok: true });
}
const SAFE = {
  "cache-control": "no-store", "x-content-type-options": "nosniff", "referrer-policy": "no-referrer",
  "x-frame-options": "DENY", "x-robots-tag": "noindex, nofollow", "strict-transport-security": "max-age=31536000",
};
const reply = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...SAFE, "content-type": "application/json", ...headers } });
function html(make, status = 200) {
  const nonce = hex(crypto.getRandomValues(new Uint8Array(16)));
  return new Response(make(nonce), { status, headers: {
    ...SAFE, "content-type": "text/html; charset=utf-8",
    "content-security-policy": `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' blob:; ` +
      "connect-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  } });
}

async function route(req, env) {
  const url = new URL(req.url), at = `${req.method} ${url.pathname}`;
  if (at === "GET /icon.png") return new Response(Uint8Array.from(atob(ICON), (c) => c.charCodeAt(0)), { headers: { ...SAFE, "cache-control": "public, max-age=86400", "content-type": "image/png" } });
  if (at === "GET /manifest.json") return reply(MANIFEST);
  if (at === "GET /robots.txt") return new Response("User-agent: *\nDisallow: /\n", { headers: SAFE });
  const missing = notReady(env);
  if (missing.length) return html((n) => setupPage(n, missing), 503);  // closed until it is set up properly
  if (req.method === "POST" && req.headers.get("origin") !== url.origin) throw new Bad("別のサイトからの送信は受け付けません", 403);
  if (at === "POST /api/login") return doLogin(req, env);
  if (!(await signedIn(req, env))) {
    if (at === "GET /") return html(loginPage);
    throw new Bad("ログインし直してください", 401);
  }
  if (at === "GET /") return html((n) => appPage(n, handle(env)));
  if (at === "GET /api/posts")
    return reply((await all(env, "SELECT * FROM posts WHERE status<>'posted' UNION ALL SELECT * FROM (SELECT * FROM posts WHERE status='posted' ORDER BY posted_at DESC LIMIT 30)"))
      .map((d) => ({ ...d, images: JSON.parse(d.images) })));
  if (at === "POST /api/save") return save(req, env);
  if (at === "POST /api/act") return act(req, env);
  if (at === "POST /api/image") return addImage(req, env);
  if (at === "POST /api/check") return check(env);
  if (at === "POST /api/logout") return reply({ ok: true }, 200, { "set-cookie": cookie("", 0) });
  if (at === "GET /api/image") {
    const key = url.searchParams.get("key") ?? "";
    const body = KEY.test(key) && (await env.IMG.get(key, "arrayBuffer"));
    if (body) return new Response(body, { headers: { ...SAFE, "content-type": "image/jpeg" } });
  }
  throw new Bad("見つかりません", 404);
}

export default {
  async fetch(req, env) {
    try { return await route(req, env); }
    catch (e) {
      if (e instanceof Bad) return reply({ error: e.message }, e.status);
      console.error(e?.message);  // never the request or any secret
      return reply({ error: "うまくいきませんでした。少し待ってやり直してください" }, 500);
    }
  },
  async scheduled(event, env) {
    await postDue(env);
    if (new Date(event.scheduledTime).toISOString().slice(11, 16) === "18:30") await cleanup(env);  // 03:30 JST
  },
};
