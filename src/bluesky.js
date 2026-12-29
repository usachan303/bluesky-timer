// Everything that talks to Bluesky, plus the text rules. No storage, no web page.
export const MAX_TEXT = 300, MAX_ALT = 2000, MAX_IMAGE = 2_000_000, MAX_REPLIES = 10;
const ENTRY = "https://bsky.social";
const seg = new Intl.Segmenter("ja", { granularity: "grapheme" });
const enc = new TextEncoder();

export const APP_PASSWORD = /^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/;

export class Rejected extends Error {}   // Bluesky clearly refused: nothing was created
export class Transient extends Error {}  // network or server trouble: a write may or may not have happened

export const length = (t) => { let n = 0; for (const _ of seg.segment(t)) n++; return n; };

/** Cut into parts of at most `limit` characters, preferring a line break, then a sentence end or a space. */
export function splitText(text, limit = MAX_TEXT) {
  let rest = [...seg.segment(text.trim())].map((s) => s.segment);
  const out = [];
  while (rest.length > limit) {
    let cut = 0;
    for (const seps of ["\n", "。．.!?！？", "、,， "]) {
      for (let i = limit - 1; i >= limit / 2; i--) if (seps.includes(rest[i])) { cut = i + 1; break; }
      if (cut) break;
    }
    cut ||= limit;
    const part = rest.slice(0, cut).join("").trim();
    if (part) out.push(part);
    while (cut < rest.length && !rest[cut].trim()) cut++;
    rest = rest.slice(cut);
  }
  if (rest.length) out.push(rest.join(""));
  return out;
}

/** Links and hashtags need explicit UTF-8 byte ranges. */
export function facets(text) {
  const out = [], taken = [];
  const add = (s, len, feature) => {
    const byteStart = enc.encode(text.slice(0, s)).length;
    out.push({ index: { byteStart, byteEnd: byteStart + enc.encode(text.slice(s, s + len)).length }, features: [feature] });
    taken.push([s, s + len]);
  };
  for (const m of text.matchAll(/https?:\/\/[^\s<>「」（）()、。]+/g)) {
    const uri = m[0].replace(/[.,!?;:]+$/, "");
    if (URL.canParse(uri)) add(m.index, uri.length, { $type: "app.bsky.richtext.facet#link", uri });
  }
  for (const m of text.matchAll(/(^|\s)[#＃]([^\s#＃]+)/g)) {
    const tag = m[2].replace(/[.,!?;:、。！？]+$/, ""), s = m.index + m[1].length;
    if (tag && length(tag) <= 64 && !/^\d+$/.test(tag) && !taken.some(([a, b]) => a <= s && s < b))
      add(s, tag.length + 1, { $type: "app.bsky.richtext.facet#tag", tag });
  }
  return out;
}

async function call(url, body, type, token) {
  let res, data;
  try {
    res = await fetch(url, {
      method: "POST", body, redirect: "manual", signal: AbortSignal.timeout(30_000),
      headers: { "content-type": type, ...(token && { authorization: "Bearer " + token }) },
    });
    data = await res.json().catch(() => null);
  } catch (e) {
    throw new Transient("通信できませんでした（" + e.name + "）");
  }
  if (res.ok && data) return data;
  const text = `HTTP ${res.status} ${data?.error ?? ""} ${data?.message ?? ""}`.trim().slice(0, 200);
  throw new (res.status >= 400 && res.status < 500 && ![408, 429].includes(res.status) ? Rejected : Transient)(text);
}

export async function login(handle, password) {
  if (!APP_PASSWORD.test(password ?? ""))
    throw new Rejected("BSKY_APP_PASSWORD がアプリパスワードの形ではありません");
  const s = await call(ENTRY + "/xrpc/com.atproto.server.createSession",
    JSON.stringify({ identifier: handle, password }), "application/json");
  if (String(s.handle).toLowerCase() !== handle) throw new Rejected("ログインした先のハンドルが設定と違います");
  let base = ENTRY;
  for (const v of s.didDoc?.service ?? []) {
    const u = URL.canParse(v.serviceEndpoint) && new URL(v.serviceEndpoint);
    if (String(v.id).endsWith("#atproto_pds") && u && u.protocol === "https:") base = u.origin;
  }
  return {
    upload: async (bytes) => (await call(base + "/xrpc/com.atproto.repo.uploadBlob", bytes, "image/jpeg", s.accessJwt)).blob,
    create: async (record) => {
      const r = await call(base + "/xrpc/com.atproto.repo.createRecord",
        JSON.stringify({ repo: s.did, collection: "app.bsky.feed.post", record }), "application/json", s.accessJwt);
      if (!r.uri || !r.cid) throw new Transient("投稿の返事に番号がありません");
      return { uri: r.uri, cid: r.cid };
    },
  };
}

export function record(text, { embed, reply, label } = {}) {
  const f = facets(text);
  return {
    $type: "app.bsky.feed.post", text, langs: ["ja"], createdAt: new Date().toISOString(),
    ...(f.length && { facets: f }), ...(embed && { embed }), ...(reply && { reply }),
    ...(label && { labels: { $type: "com.atproto.label.defs#selfLabels", values: [{ val: label }] } }),
  };
}
