// The phone screens. Text from drafts is only ever placed with textContent / value, never as HTML.
export const MANIFEST = {
  name: "Bluesky 予約投稿", short_name: "予約投稿", start_url: "/", display: "standalone", lang: "ja",
  background_color: "#eaf5ff", theme_color: "#4aa8f5", icons: [{ src: "/icon.png", sizes: "512x512", type: "image/png" }],
};

const CSS = `
:root{color-scheme:light dark;--bg:#eef6fd;--card:#fff;--ink:#17233b;--sub:#5b6b85;--line:#d5e2ef;--acc:#0a6fc2;--ok:#127a3e;--bad:#c62828}
@media(prefers-color-scheme:dark){:root{--bg:#0d1420;--card:#172133;--ink:#eef3fa;--sub:#a3b2c9;--line:#2b3a52;--acc:#4aa8f5;--ok:#3fbf74;--bad:#ff8080}}
*{box-sizing:border-box}[hidden]{display:none!important}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 -apple-system,"Hiragino Sans","Noto Sans JP",sans-serif;padding:env(safe-area-inset-top) 0 calc(32px + env(safe-area-inset-bottom))}
main{max-width:620px;margin:0 auto;padding:16px}main,#list,#ims{display:grid;gap:16px;min-width:0}
h1{font-size:20px;margin:0;display:flex;align-items:center;gap:10px}h1 img{width:36px;height:36px;border-radius:9px}
h2{font-size:15px;margin:8px 0 0;color:var(--sub)}p{margin:0}
.card{background:var(--card);border:1px solid var(--line);border-radius:16px;padding:16px;display:grid;gap:12px;min-width:0}
label{display:grid;gap:4px;font-size:14px;color:var(--sub);min-width:0}
input,textarea,select{font:inherit;font-size:16px;color:var(--ink);background:var(--bg);border:1px solid var(--line);border-radius:10px;padding:10px;width:100%;min-width:0}
textarea{min-height:120px;resize:vertical}
button,.pick{font:inherit;font-weight:600;min-height:46px;padding:8px 18px;border-radius:23px;border:1px solid var(--line);background:var(--card);color:var(--ink);cursor:pointer;display:inline-grid;place-items:center}
.main{background:var(--acc);border-color:var(--acc);color:#fff}@media(prefers-color-scheme:dark){.main{color:#08131f}}
.del{color:var(--bad)}button:disabled{opacity:.5}
:focus-visible{outline:3px solid var(--acc);outline-offset:2px}.pick:focus-within{outline:3px solid var(--acc);outline-offset:2px}
.row{display:flex;gap:10px;flex-wrap:wrap;align-items:center}.sub{color:var(--sub);font-size:14px}.bad{color:var(--bad);font-size:14px}
.st{font-size:13px;font-weight:700;border:1px solid currentColor;border-radius:99px;padding:1px 10px;color:var(--sub)}
.st.approved,.st.posted{color:var(--ok)}.st.failed,.st.uncertain{color:var(--bad)}
.text{white-space:pre-wrap;overflow-wrap:anywhere}.pics{display:grid;grid-template-columns:1fr 1fr;gap:6px}.pics.one{grid-template-columns:1fr}
.pics img,.im img{width:100%;border-radius:12px;display:block}.im{border-top:1px solid var(--line);padding-top:12px;display:grid;gap:8px}.im img{max-width:180px}
.file{position:absolute;opacity:0;width:1px;height:1px}a{color:var(--acc)}details .text{border-left:3px solid var(--line);padding-left:10px;margin-top:8px}
#say{position:sticky;bottom:12px;background:var(--ink);color:var(--bg);border-radius:12px;padding:12px 16px}`;

const shell = (nonce, body, script = "") => `<!doctype html><html lang="ja"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>Bluesky 予約投稿</title>
<link rel="icon" type="image/png" href="/icon.png"><link rel="apple-touch-icon" href="/icon.png"><link rel="manifest" href="/manifest.json">
<meta name="apple-mobile-web-app-title" content="予約投稿"><style nonce="${nonce}">${CSS}</style></head>
<body><main>${body}</main>${script && `<script nonce="${nonce}">${script}</script>`}</body></html>`;

const TITLE = `<h1><img src="/icon.png" alt="">Bluesky 予約投稿</h1>`;

export const setupPage = (n, missing) => shell(n, `${TITLE}<div class="card"><p>まだ準備中です。Cloudflareの「シークレット」で、次のものを入れ直してください。</p>
<ul>${missing.map((m) => `<li>${m}</li>`).join("")}</ul></div>`);

export const loginPage = (n) => shell(n, `${TITLE}<form class="card" id="f">
<input type="text" name="username" value="bluesky-timer" autocomplete="username" hidden>
<label>管理用パスワード<input type="password" id="p" autocomplete="current-password" required></label>
<button class="main">ログイン</button><p class="bad" id="m" role="alert"></p></form>`, String.raw`
document.getElementById("f").addEventListener("submit", async (e) => {
  e.preventDefault();
  const m = document.getElementById("m"), b = e.target.querySelector("button");
  b.disabled = true; m.textContent = "";
  try {
    const r = await fetch("/api/login", { method: "POST", body: JSON.stringify({ password: document.getElementById("p").value }) });
    if (r.ok) return location.reload();
    m.textContent = (await r.json()).error;
  } catch (_) { m.textContent = "通信できませんでした"; }
  b.disabled = false;
});`);

export const appPage = (n, handle) => shell(n, `<header class="row">${TITLE}</header>
<p class="sub">承認した投稿だけが、その日時に @${handle.replace(/[^a-z0-9.-]/g, "") || "（ハンドル未設定）"} から自動で出ます。</p>
<button class="main" id="new">＋ 新しい投稿を作る</button>
<form class="card" id="ed" hidden>
<label>投稿日時（日本時間）<input type="datetime-local" id="when"></label>
<label>本文<textarea id="body"></textarea><span id="bc"></span></label>
<div id="ims"></div>
<div><label class="pick" id="pick">画像を追加（4枚まで）<input class="file" type="file" id="file" accept="image/*" multiple></label></div>
<label>続き（任意。300文字ごとに分けて返信でつなげます）<textarea id="more"></textarea></label>
<label>画像の注意ラベル<select id="label"><option value="">なし</option><option value="sexual">きわどい（suggestive）</option><option value="nudity">ヌード（性的でないもの）</option><option value="porn">成人向け</option></select></label>
<div class="row"><button class="main" type="submit">下書きに保存</button><button type="button" id="close">閉じる</button></div></form>
<div id="list"></div><div><button id="chk">Blueskyとの接続を確認</button> <button id="out">ログアウト</button></div><p id="say" role="status" hidden></p>`, CLIENT);

const CLIENT = String.raw`
const $ = (id) => document.getElementById(id), MAXALT = 2000, LIMIT = 2000000;
const STATE = { draft: "下書き", approved: "承認済み（投稿待ち）", posting: "投稿中", posted: "投稿済み", uncertain: "要確認", failed: "失敗" };
let editing = null, images = [], dirty = false, sayTimer;
const seg = new Intl.Segmenter("ja", { granularity: "grapheme" });
const count = (t) => [...seg.segment(t.trim())].length;
function el(tag, props, ...kids) { const e = Object.assign(document.createElement(tag), props || {}); e.append(...kids.filter((k) => k != null)); return e; }
function say(t) { $("say").textContent = t; $("say").hidden = false; clearTimeout(sayTimer); sayTimer = setTimeout(() => { $("say").hidden = true; }, 6000); }
async function api(path, body) {
  let r;
  try { r = await fetch(path, body === undefined ? {} : { method: "POST", body: body instanceof Blob ? body : JSON.stringify(body) }); }
  catch (_) { throw new Error("通信できませんでした。電波を確認してください"); }
  if (r.status === 401) { if (!dirty) location.reload(); throw new Error("ログインが切れました。文章をコピーしてから開き直してください"); }
  const d = await r.json();
  if (!r.ok) throw new Error(d.error);
  return d;
}
const safely = (fn) => async (e) => { const b = e && e.submitter || e && e.currentTarget; if (b && "disabled" in b) b.disabled = true;
  try { await fn(e); } catch (x) { say(x.message); } finally { if (b && "disabled" in b) b.disabled = false; } };

const jst = (ms) => new Date(ms + 9 * 3600000);
const inputTime = (ms) => ms ? jst(ms).toISOString().slice(0, 16) : "";
const showTime = (ms) => { if (!ms) return "日時未定"; const d = jst(ms), p = (n) => String(n).padStart(2, "0");
  return (d.getUTCMonth() + 1) + "月" + d.getUTCDate() + "日（" + "日月火水木金土"[d.getUTCDay()] + "）" + p(d.getUTCHours()) + ":" + p(d.getUTCMinutes()); };

// Redraw as JPEG under 2 MB on the phone itself; this also drops the location and other hidden data.
async function shrink(file) {
  const url = URL.createObjectURL(file), img = new Image();
  try { img.src = url; await img.decode(); } catch (_) { URL.revokeObjectURL(url); throw new Error("読めない画像がありました"); }
  let side = Math.min(2000, Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement("canvas");
  try {
    for (;;) {
      const k = side / Math.max(img.naturalWidth, img.naturalHeight);
      c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
      const g = c.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
      for (const q of [0.92, 0.85, 0.75]) {
        const b = await new Promise((r) => c.toBlob(r, "image/jpeg", q));
        if (!b) throw new Error("画像を変換できませんでした");
        if (b.size <= LIMIT) return { blob: b, w: c.width, h: c.height };
      }
      side = Math.round(side * 0.8);
    }
  } finally { URL.revokeObjectURL(url); }
}

const src = (i) => i.url || (i.url = i.blob ? URL.createObjectURL(i.blob) : "/api/image?key=" + encodeURIComponent(i.key));
function counter(input, out, max, len) { const f = () => { const n = len(input.value); out.textContent = n + " / " + max + " 文字"; out.className = n > max ? "bad" : "sub"; }; input.addEventListener("input", f); f(); }
function drawImages() {
  $("ims").replaceChildren(...images.map((i, n) => {
    const alt = el("textarea", { value: i.alt || "" }), c = el("span");
    counter(alt, c, MAXALT, (t) => t.trim().length);
    alt.addEventListener("input", () => { i.alt = alt.value; });
    const move = n ? el("button", { type: "button", textContent: "前へ", onclick: () => { images.splice(n - 1, 0, images.splice(n, 1)[0]); dirty = true; drawImages(); } }) : null;
    return el("div", { className: "im" }, el("img", { src: src(i), alt: (n + 1) + "枚目の画像" }),
      el("label", {}, (n + 1) + "枚目のALT（任意・改行もそのまま入ります）", alt, c),
      el("div", { className: "row" }, move, el("button", { type: "button", className: "del", textContent: "この画像を外す", onclick: () => { images.splice(n, 1); dirty = true; drawImages(); } })));
  }));
  $("pick").hidden = images.length >= 4;
}
function openEditor(d) {
  if (dirty && !confirm("保存していない内容があります。破棄しますか？")) return;
  editing = d ? d.id : null; images = d ? d.images.map((i) => ({ ...i })) : [];
  $("when").value = inputTime(d && d.scheduled_at); $("body").value = d ? d.body : ""; $("more").value = d ? d.more : ""; $("label").value = d ? d.label : "";
  $("body").dispatchEvent(new Event("input")); drawImages(); dirty = false;
  $("ed").hidden = false; $("ed").scrollIntoView({ block: "start" });
}
counter($("body"), $("bc"), 300, count);
$("ed").addEventListener("input", () => { dirty = true; });
$("new").onclick = () => openEditor(null);
$("close").onclick = () => { if (dirty && !confirm("保存していない内容があります。破棄しますか？")) return; dirty = false; $("ed").hidden = true; };
$("file").addEventListener("change", safely(async () => {
  const files = [...$("file").files].slice(0, 4 - images.length); $("file").value = "";
  for (const f of files) { images.push({ ...(await shrink(f)), alt: "" }); dirty = true; drawImages(); }
}));
$("ed").addEventListener("submit", safely(async (e) => {
  e.preventDefault();
  for (const i of images) if (!i.key) { say("画像を送っています…"); i.key = (await api("/api/image", i.blob)).key; }
  await api("/api/save", values({ id: editing, when: $("when").value, body: $("body").value, more: $("more").value, label: $("label").value, images }));
  dirty = false; $("ed").hidden = true; say("下書きに保存しました。確認して承認してください"); await load();
}));
const values = (d, approve) => ({ id: d.id, when: d.when === undefined ? inputTime(d.scheduled_at) : d.when, body: d.body, more: d.more, label: d.label,
  images: d.images.map((i) => ({ key: i.key, alt: i.alt, w: i.w, h: i.h })), approve: approve === true });

function card(d) {
  const uri = (d.post_uri || "").replace("at://", "").split("/"), can = ["draft", "approved", "failed"].includes(d.status);
  const b = (text, fn, cls) => { const x = el("button", { type: "button", textContent: text, className: cls || "" }); x.onclick = safely(fn); return x; };
  const live = d.status !== "posted" && d.images.length;
  return el("section", { className: "card" },
    el("div", { className: "row" }, el("span", { className: "st " + d.status, textContent: STATE[d.status] }), el("strong", { textContent: showTime(d.scheduled_at) })),
    d.error ? el("p", { className: "bad", textContent: d.error }) : null,
    d.body ? el("p", { className: "text", textContent: d.body }) : null,
    live ? el("div", { className: "pics" + (d.images.length === 1 ? " one" : "") }, ...d.images.map((i, n) => el("img", { src: src(i), alt: (n + 1) + "枚目の画像", loading: "lazy" }))) : null,
    ...d.images.map((i, n) => i.alt ? el("details", {}, el("summary", { textContent: (n + 1) + "枚目のALT（" + i.alt.length + "文字）" }), el("p", { className: "text", textContent: i.alt })) : null),
    d.more ? el("details", {}, el("summary", { textContent: "返信でつなげる続き" }), el("p", { className: "text", textContent: d.more })) : null,
    d.label ? el("p", { className: "sub", textContent: "注意ラベル: " + d.label }) : null,
    uri.length === 3 ? el("a", { href: "https://bsky.app/profile/" + uri[0] + "/post/" + uri[2], target: "_blank", rel: "noopener noreferrer", textContent: "Blueskyで投稿を開く" }) : null,
    el("div", { className: "row" },
      d.status === "draft" || d.status === "failed" ? b("この内容と日時で承認", async () => {
        const r = await api("/api/save", values(d, true)); say(r.status === "approved" ? showTime(d.scheduled_at) + " に投稿します" : "承認できません: " + r.problems.join("、")); await load(); }, "main") : null,
      d.status === "approved" ? b("承認を取り消す", async () => { await api("/api/act", { id: d.id, action: "unapprove" }); await load(); }) : null,
      can ? b("編集", async () => openEditor(d)) : null,
      d.status !== "posting" ? b(d.status === "posted" ? "一覧から消す" : "削除", async () => {
        if (!confirm(d.status === "posted" ? "この一覧から消しますか？（Blueskyの投稿は残ります）" : "この投稿を削除しますか？元に戻せません")) return;
        await api("/api/act", { id: d.id, action: "delete" }); await load(); }, "del") : null));
}
async function load() {
  const all = await api("/api/posts"), wait = all.filter((d) => d.status !== "posted").sort((a, b) => (a.scheduled_at || 9e15) - (b.scheduled_at || 9e15));
  const done = all.filter((d) => d.status === "posted");
  const group = (title, ds) => [el("h2", { textContent: title }), ...(ds.length ? ds.map(card) : [el("p", { className: "sub", textContent: "まだありません。" })])];
  $("list").replaceChildren(...group("これから投稿（早い順）", wait), ...group("投稿済み（新しい順）", done));
}
$("chk").onclick = safely(async () => { await api("/api/check", {}); say("Blueskyとつながりました（投稿はしていません）"); });
$("out").onclick = safely(async () => { await api("/api/logout", {}); location.reload(); });
addEventListener("beforeunload", (e) => { if (dirty) e.preventDefault(); });
document.addEventListener("visibilitychange", () => { if (!document.hidden) load().catch(() => {}); });
load().catch((e) => say(e.message));`;
