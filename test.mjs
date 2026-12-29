// Offline tests: SQLite stands in for D1, a Map for KV, a fake fetch for Bluesky.   node --test test.mjs
import { DatabaseSync } from "node:sqlite";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import * as bs from "./src/bluesky.js";

const ORIGIN = "https://t.example", PW = "correct-horse-battery-staple-1", MIN = 60_000;
let env, cookie, app, mod, fake;

function d1() {
  const s = new DatabaseSync(":memory:");
  const prepare = (sql) => ({ args: [], bind(...a) { return { ...this, args: a }; }, run() {
    const st = s.prepare(sql);
    if (/RETURNING|^\s*SELECT/i.test(sql)) { const results = st.all(...this.args); return { results, meta: { changes: results.length } }; }
    return { results: [], meta: { changes: Number(st.run(...this.args).changes) } };
  } });
  return { prepare, batch: async (l) => l.map((x) => x.run()) };
}
const kv = () => ({ m: new Map(), async put(k, v) { this.m.set(k, v); }, async get(k) { return this.m.get(k) ?? null; }, async delete(k) { this.m.delete(k); },
  async list({ cursor = 0 }) { const all = [...this.m.keys()].sort(), end = cursor + 2;  // two keys a page
    return { keys: all.slice(cursor, end).map((name) => ({ name })), list_complete: end >= all.length, cursor: end }; } });

function bluesky({ fail = {}, loginStatus = 200 } = {}) {
  const f = { records: [], urls: [], n: 0 };
  globalThis.fetch = async (url, o) => {
    f.urls.push(url);
    if (url.endsWith("createSession")) return Response.json({ handle: "example.bsky.social", did: "did:plc:x", accessJwt: "t",
      didDoc: { service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example" }] } }, { status: loginStatus });
    if (url.endsWith("uploadBlob")) return Response.json({ blob: { size: o.body.byteLength } });
    const how = fail[++f.n];
    if (how === "drop") throw new Error("network");
    if (how) return Response.json({ error: "x" }, { status: how });
    f.records.push(JSON.parse(o.body).record);
    return Response.json({ uri: `at://did:plc:x/app.bsky.feed.post/r${f.n}`, cid: `c${f.n}` });
  };
  return f;
}

const send = (method, path, body, h = {}) => app.fetch(new Request(ORIGIN + path, { method, body,
  headers: { "cf-connecting-ip": "1.1.1.1", ...(method === "POST" && { origin: ORIGIN, "content-length": String(body?.byteLength ?? body?.length ?? 0) }), ...(cookie && { cookie }), ...h } }), env);
const post = (path, data, h) => send("POST", path, JSON.stringify(data), h);
const login = (password, h) => post("/api/login", { password }, h);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
const at = (ms) => new Date(Date.now() + ms + 9 * 3600_000).toISOString().slice(0, 16);
const row = async (id) => (await (await send("GET", "/api/posts")).json()).find((d) => d.id === id);
async function approved(extra = {}) {  // approved for 5 minutes from now
  const r = await (await post("/api/save", { when: at(5 * MIN), body: "おはよう", approve: true, ...extra })).json();
  assert.equal(r.status, "approved", JSON.stringify(r));
  return r.id;
}
const later = (min = 6) => mod.postDue(env, Date.now() + min * MIN);

beforeEach(async () => {
  mod = await import("./src/index.js?" + Math.random());
  app = mod.default; cookie = ""; fake = bluesky();
  env = { DB: d1(), IMG: kv(), BSKY_HANDLE: "@Example.bsky.social", ADMIN_PASSWORD: PW, BSKY_APP_PASSWORD: "abcd-efgh-ijkl-mnop" };
  const r = await login(PW);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie"), /^__Host-s=.*HttpOnly; Secure; SameSite=Strict$/);
  cookie = r.headers.get("set-cookie").split(";")[0];
});

test("nothing is visible or changeable without signing in", async () => {
  const id = await approved({ body: "ひみつの下書き" }), good = cookie;
  const { key } = await (await send("POST", "/api/image", JPG)).json();
  for (const c of ["", "__Host-s=9999999999999." + "0".repeat(64), good.replace(/=\d{13}/, "=9999999999999")]) {
    cookie = c;
    const page = await (await send("GET", "/")).text();
    assert.ok(!page.includes("ひみつ") && !page.includes("example.bsky") && page.includes("管理用パスワード"));
    for (const [m, p] of [["GET", "/api/posts"], ["GET", "/api/image?key=" + key], ["POST", "/api/save"], ["POST", "/api/act"], ["POST", "/api/image"], ["POST", "/api/logout"], ["POST", "/api/check"], ["GET", "/x"]])
      assert.equal((await send(m, p, m === "POST" ? "{}" : undefined)).status, 401, p);
  }
  cookie = good;
  assert.equal((await row(id)).status, "approved");
});

test("an expired session is refused", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 31 * 86_400_000 });
  assert.equal((await send("GET", "/api/posts")).status, 401);
});

test("closed until a long admin password is set", async () => {
  for (const p of [undefined, "", "short"]) { env.ADMIN_PASSWORD = p; assert.equal((await send("GET", "/")).status, 503); assert.equal((await login(p ?? "")).status, 503); }
});

test("closed, naming only what is missing, until all three settings look right", async () => {
  for (const [k, bad] of [["BSKY_HANDLE", ""], ["BSKY_HANDLE", "usa"], ["BSKY_APP_PASSWORD", "MyPassword1"], ["BSKY_APP_PASSWORD", undefined]]) {
    const good = env[k]; env[k] = bad;
    const r = await send("GET", "/"), t = await r.text(); env[k] = good;
    assert.equal(r.status, 503); assert.ok(t.includes(k + "（") && !t.includes("ADMIN_PASSWORD（") && !t.includes("MyPassword1"));
  }
});

test("the connection check logs in and never posts", async () => {
  assert.equal((await post("/api/check", {})).status, 200);
  assert.deepEqual([fake.urls.length, fake.records.length], [1, 0]);
  bluesky({ loginStatus: 401 });
  assert.match((await (await post("/api/check", {})).json()).error, /ハンドルとアプリパスワード/);
});

test("four pictures go out in order", async () => {
  const images = [];
  for (let i = 1; i <= 4; i++) images.push({ ...(await (await send("POST", "/api/image", JPG)).json()), alt: "絵" + i, w: i, h: 1 });
  await approved({ images }); await later();
  assert.deepEqual(fake.records[0].embed.images.map((i) => i.alt), ["絵1", "絵2", "絵3", "絵4"]);
});

test("wrong passwords lock that address, others still work", async () => {
  cookie = "";
  for (let i = 0; i < 5; i++) assert.equal((await login("nope")).status, 401);
  assert.equal((await login(PW)).status, 429);
  assert.equal((await login(PW, { "cf-connecting-ip": "2.2.2.2" })).status, 200);
});

test("the lock ends after 15 minutes", async (t) => {
  for (let i = 0; i < 7; i++) await login("nope");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * MIN });
  assert.equal((await login(PW)).status, 200);
});

test("other sites cannot send", async () => {
  for (const origin of ["https://evil.example", "null", ""]) assert.equal((await post("/api/save", { body: "x" }, { origin })).status, 403);
});

test("posts with image, ALT, label and thread, exactly once", async () => {
  const { key } = await (await send("POST", "/api/image", JPG)).json();
  const alt = "1行目\n" + "あ".repeat(1996);
  const id = await approved({ more: "い".repeat(650), label: "sexual", images: [{ key, alt, w: 20, h: 30 }] });
  await mod.postDue(env);
  assert.equal(fake.urls.length, 0);  // not yet time
  await Promise.all([later(), later()]);  // two runs at once
  await later();
  assert.equal(fake.records.length, 4);
  const [root, ...rest] = fake.records;
  assert.deepEqual([root.embed.images[0].alt, root.embed.images[0].aspectRatio], [alt, { width: 20, height: 30 }]);
  assert.equal(root.labels.values[0].val, "sexual");
  assert.deepEqual(rest.map((r) => [r.text.length, r.reply.root.cid, r.reply.parent.cid]), [[300, "c1", "c1"], [300, "c1", "c2"], [50, "c1", "c3"]]);
  assert.ok(fake.urls[1].startsWith("https://pds.example/"));
  assert.equal((await row(id)).status, "posted");
  assert.equal(env.IMG.m.size, 0);
  assert.equal((await post("/api/save", { id, body: "かえる", when: at(MIN * 9) })).status, 409);
});

test("drafts are never posted, and an edit cancels the approval", async () => {
  const id = await approved();
  await post("/api/save", { id, when: at(5 * MIN), body: "直した" });
  await later();
  assert.deepEqual([(await row(id)).status, fake.urls.length], ["draft", 0]);
});

test("cannot approve what is too long or in the past", async () => {
  for (const x of [{ body: "あ".repeat(301) }, { when: at(-MIN) }, { when: "" }, { images: [{ key: `img:1234567890123:${crypto.randomUUID()}`, alt: "a".repeat(2001) }] }]) {
    const r = await (await post("/api/save", { when: at(5 * MIN), body: "a", approve: true, ...x })).json();
    assert.equal(r.status, "draft"); assert.equal(r.problems.length, 1);
  }
});

test("an old screen cannot approve over a newer edit", async () => {
  const when = at(5 * MIN), { id } = await (await post("/api/save", { when, body: "古い" })).json();
  await post("/api/save", { id, when, body: "新しい" });
  assert.equal((await post("/api/save", { id, when, body: "古い", approve: true })).status, 409);
  assert.deepEqual([(await row(id)).status, (await row(id)).body], ["draft", "新しい"]);
  assert.equal((await (await post("/api/save", { id, when, body: "新しい", approve: true })).json()).status, "approved");
});

test("a huge text is refused, and cleanup reaches every page", async () => {
  assert.equal((await post("/api/save", { body: "a", more: "b".repeat(20_001) })).status, 400);
  for (let i = 0; i < 7; i++) await send("POST", "/api/image", JPG);
  await mod.cleanup(env, Date.now() + 2 * 86_400_000);
  assert.equal(env.IMG.m.size, 0);
});

test("over an hour late is not posted", async () => {
  const id = await approved();
  await later(66);
  assert.deepEqual([(await row(id)).status, fake.urls.length], ["failed", 0]);
});

test("trouble before sending is retried; refused login is not", async () => {
  const id = await approved();
  bluesky({ loginStatus: 502 }); await later();
  assert.equal((await row(id)).status, "approved");
  bluesky(); await later();
  assert.equal((await row(id)).status, "posted");
  const b = await approved();
  bluesky({ loginStatus: 401 }); await later();
  assert.equal((await row(b)).status, "failed");
});

test("an unclear result is never sent again", async () => {
  const a = await approved(); bluesky({ fail: { 1: "drop" } }); await later();
  const b = await approved({ more: "つづき" }); bluesky({ fail: { 2: 400 } }); await later();
  const f = bluesky(); await later();
  assert.deepEqual([(await row(a)).status, (await row(b)).status, f.urls.length], ["uncertain", "uncertain", 0]);
});

test("a run that died midway becomes 'uncertain'", async () => {
  const id = await approved();
  await env.DB.prepare("UPDATE posts SET status='posting', claimed_at=1 WHERE id=?").bind(id).run();
  assert.equal((await post("/api/act", { id, action: "delete" })).status, 409);
  await later();
  assert.deepEqual([(await row(id)).status, fake.urls.length], ["uncertain", 0]);
});

test("image upload and cleanup", async () => {
  assert.equal((await send("POST", "/api/image", new TextEncoder().encode("GIF89a"))).status, 400);
  assert.equal((await send("POST", "/api/image", JPG, { "content-length": "2000001" })).status, 413);
  const { key } = await (await send("POST", "/api/image", JPG)).json(), { key: spare } = await (await send("POST", "/api/image", JPG)).json();
  assert.equal((await send("GET", "/api/image?key=" + key)).headers.get("content-type"), "image/jpeg");
  await post("/api/save", { body: "a", images: [{ key }] });
  assert.equal(await mod.cleanup(env), 0);  // too new
  await mod.cleanup(env, Date.now() + 2 * 86_400_000);
  assert.deepEqual([env.IMG.m.has(key), env.IMG.m.has(spare)], [true, false]);
});

test("wrong account or a normal password is refused without leaking it", async () => {
  await assert.rejects(bs.login("other.bsky.social", "abcd-efgh-ijkl-mnop"), bs.Rejected);
  await assert.rejects(bs.login("example.bsky.social", "MyPassword1"), (e) => e instanceof bs.Rejected && !e.message.includes("MyPassword1"));
});

test("text rules", () => {
  const t = "朝だよ🥰 #おはよう https://a.example/b#c。", b = Buffer.from(t);
  assert.deepEqual(bs.facets(t).map((f) => b.subarray(f.index.byteStart, f.index.byteEnd).toString()).sort(), ["#おはよう", "https://a.example/b#c"]);
  const long = "word ".repeat(200) + "👨‍👩‍👧".repeat(400), parts = bs.splitText(long);
  assert.ok(parts.every((p) => bs.length(p) > 0 && bs.length(p) <= 300));
  assert.equal(parts.join("").replace(/\s/g, ""), long.replace(/\s/g, ""));
  assert.deepEqual(bs.splitText("  "), []);
});
