import { test } from "node:test";
import assert from "node:assert/strict";
import { validate, createAd, makeGraph, setStatus, syncAd, cfgFromEnv, buildTargeting, adLink, connectionStatus, InputError, MetaError, type Cfg, type AdRow, type Store } from "../supabase/functions/meta-ads/meta.ts";

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1]).toString("base64") + "AAAA";
const UUID = "3f2a9c1e-8b7d-4c5a-9e11-0a1b2c3d4e5f";
const TOKEN = "EAAB_SECRET_TOKEN_123";
const LIM = { minDaily: 100, maxDaily: 1000, maxTotal: 10000 };
const good = () => ({ reqId: UUID, districts: ["Kollam"], dailyBudget: 500, days: 7, headline: "Delivery riders wanted", text: "Join as a bike rider. Weekly pay. No fee.", imageB64: JPEG, mode: "paused" });
const cfg = (o: Partial<Cfg> = {}): Cfg => ({ token: TOKEN, adAccountId: "123456789", pageId: "99887766", siteUrl: "https://riders.example.com/", version: "v25.0", ...LIM, sleep: async () => {}, now: () => Date.UTC(2026, 11, 10), ...o });

type Call = { method: string; path: string; p: URLSearchParams };
function fakeGraph(opts: { fail?: Array<{ re: RegExp; method?: string; times?: number; status?: number; error: any }>; currency?: string; accountStatus?: number } = {}) {
  const calls: Call[] = []; const fails = (opts.fail ?? []).map((x) => ({ ...x, left: x.times ?? 99 }));
  const f = async (url: string, init: any = {}) => {
    const u = new URL(url); const method = init.method ?? "GET";
    const p = new URLSearchParams(method === "POST" ? init.body : u.search); const path = u.pathname.replace(/^\/v[\d.]+\//, "");
    calls.push({ method, path, p });
    for (const x of fails) if (x.re.test(path) && (!x.method || x.method === method) && x.left > 0) { x.left--; return new Response(JSON.stringify({ error: x.error }), { status: x.status ?? 400 }); }
    const ok = (o: unknown) => new Response(JSON.stringify(o), { status: 200 });
    if (method === "GET" && path === "act_123456789") return ok({ name: "Acct", currency: opts.currency ?? "INR", account_status: opts.accountStatus ?? 1 });
    if (path === "search") return ok({ data: [{ key: "1745", name: "Kerala", country_code: "IN" }] });
    if (path.endsWith("/adimages")) return ok({ images: { "x.jpg": { hash: "H1" } } });
    if (path.endsWith("/campaigns")) return ok({ id: "C1" });
    if (path.endsWith("/adsets")) return ok({ id: "S1" });
    if (path.endsWith("/adcreatives")) return ok({ id: "R1" });
    if (path.endsWith("/ads")) return ok({ id: "A1" });
    if (method === "GET" && path === "A1") return ok({ effective_status: "PENDING_REVIEW", issues_info: [{ error_summary: "Needs fix" }] });
    if (path === "A1/insights") return ok({ data: [{ impressions: "1200", clicks: "45", spend: "321.5" }] });
    if (method === "GET" && path === "99887766") return ok({ name: "My Page" });
    return ok({ success: true });
  };
  return { f: f as any, calls };
}
function memStore(): Store & { rows: Map<string, AdRow> } {
  const rows = new Map<string, AdRow>(); let n = 0;
  return { rows,
    async insertAd(r) { const ex = [...rows.values()].find((x) => x.req_id === r.req_id); if (ex) return { row: ex, existed: true };
      const row = { id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`, ...r } as AdRow; rows.set(row.id, row); return { row, existed: false }; },
    async updateAd(id, patch) { const row = { ...rows.get(id)!, ...patch } as AdRow; rows.set(id, row); return row; } };
}
const posts = (c: Call[]) => c.filter((x) => x.method === "POST").map((x) => x.path.replace(/^act_\d+\//, ""));

test("validate: accepts a good request and normalises it", () => {
  const v = validate({ ...good(), text: "  Line one\u0000\nLine two  ", districts: ["Kollam", "Kollam"] }, LIM);
  assert.deepEqual(v.districts, ["Kollam"]); assert.equal(v.text, "Line one\nLine two");
  assert.deepEqual(validate({ ...good(), allKerala: true }, LIM).districts, []);
});
test("validate: rejects every bad field and reports them together", () => {
  const bad = (o: object) => { try { validate({ ...good(), ...o }, LIM); return null; } catch (e) { assert.ok(e instanceof InputError); return (e as InputError).fields; } };
  assert.ok(bad({ dailyBudget: 50 })?.dailyBudget); assert.ok(bad({ dailyBudget: 5000 })?.dailyBudget); assert.ok(bad({ dailyBudget: 250.5 })?.dailyBudget);
  assert.ok(bad({ dailyBudget: "abc" })?.dailyBudget); assert.ok(bad({ days: 0 })?.days); assert.ok(bad({ days: 31 })?.days);
  assert.ok(bad({ dailyBudget: 1000, days: 30 })?.days, "total spend cap");
  assert.ok(bad({ districts: ["Atlantis"] })?.districts); assert.ok(bad({ districts: "Kollam" })?.districts);
  assert.ok(bad({ reqId: "nope" })?.reqId); assert.ok(bad({ headline: "x" })?.headline); assert.ok(bad({ headline: "x".repeat(41) })?.headline);
  assert.ok(bad({ text: "short" })?.text); assert.ok(bad({ mode: "later" })?.mode);
  assert.ok(bad({ imageB64: "" })?.image); assert.ok(bad({ imageB64: Buffer.from("<html>not an image</html>").toString("base64") })?.image);
  assert.ok(bad({ imageB64: "A".repeat(4_000_001) })?.image); assert.ok(bad({ imageB64: "***" })?.image);
  assert.equal(Object.keys(bad({ dailyBudget: 1, days: 99, headline: "" })!).length, 3);
  assert.throws(() => validate(null, LIM), InputError);
});
test("create (paused): correct Meta objects, employment category, Kerala region, attribution link", async () => {
  const g = fakeGraph(); const s = memStore();
  const r = await createAd(makeGraph(cfg(), g.f), s, cfg(), validate({ ...good(), districts: [] }, LIM), "hr@x.com");
  assert.deepEqual(posts(g.calls), ["adimages", "campaigns", "adsets", "adcreatives", "ads"]);
  const by = (p: string) => g.calls.find((c) => c.method === "POST" && c.path.endsWith(p))!.p;
  const camp = by("/campaigns"); assert.equal(camp.get("objective"), "OUTCOME_TRAFFIC"); assert.equal(camp.get("status"), "PAUSED");
  assert.equal(camp.get("is_adset_budget_sharing_enabled"), "false", "Meta error 100/4834011: must be sent explicitly when budget is on the ad set");
  assert.equal(camp.get("special_ad_categories"), '["EMPLOYMENT"]'); assert.equal(camp.get("special_ad_category_country"), '["IN"]');
  const set = by("/adsets"); assert.equal(set.get("daily_budget"), "50000", "₹500 = 50000 paise"); assert.equal(set.get("status"), "PAUSED");
  const tg = JSON.parse(set.get("targeting")!); assert.deepEqual(tg.geo_locations.regions, [{ key: "1745" }]);
  assert.equal(tg.age_min, 18); assert.equal(tg.age_max, 65); assert.equal(tg.gender, undefined);
  assert.equal(new Date(set.get("end_time")!).getTime() - new Date(set.get("start_time")!).getTime(), 7 * 86400000);
  const cr = JSON.parse(by("/adcreatives").get("object_story_spec")!).link_data;
  assert.equal(cr.call_to_action.type, "APPLY_NOW"); assert.equal(cr.image_hash, "H1");
  const u = new URL(cr.link); assert.equal(u.searchParams.get("src"), "meta"); assert.equal(u.searchParams.get("ad"), r.ad.id);
  assert.equal(by("/adcreatives").get("url_tags"), "ps={{site_source_name}}");
  assert.equal(r.ad.status, "paused"); assert.equal(r.ad.meta_ad_id, "A1"); assert.equal(r.duplicate, false);
});
test("create (live): activates campaign, ad set, ad in that order", async () => {
  const g = fakeGraph(); const s = memStore();
  const r = await createAd(makeGraph(cfg(), g.f), s, cfg(), validate({ ...good(), mode: "live" }, LIM), null);
  const act = g.calls.filter((c) => c.method === "POST" && c.p.get("status") === "ACTIVE").map((c) => c.path);
  assert.deepEqual(act, ["C1", "S1", "A1"]); assert.equal(r.ad.status, "active");
});
test("create (live): if activation fails the ad stays paused and says why", async () => {
  const g = fakeGraph({ fail: [{ re: /^S1$/, method: "POST", error: { code: 100, message: "bad" } }] }); const s = memStore();
  const r = await createAd(makeGraph(cfg(), g.f), s, cfg(), validate({ ...good(), mode: "live" }, LIM), null);
  assert.equal(r.ad.status, "paused"); assert.match(String(r.ad.last_error), /could not start/);
});
test("districts: radius targeting around each district", () => {
  const t = buildTargeting(["Kollam", "Wayanad"], null);
  assert.equal(t.geo_locations.custom_locations!.length, 2); assert.ok(t.geo_locations.custom_locations!.every((l: any) => l.radius >= 25 && l.distance_unit === "kilometer"));
  assert.deepEqual(t.publisher_platforms, ["facebook", "instagram"]);
});
test("failure half-way: campaign is deleted and the row is marked failed", async () => {
  const g = fakeGraph({ fail: [{ re: /adsets$/, error: { code: 100, message: "Invalid parameter" } }] }); const s = memStore();
  await assert.rejects(() => createAd(makeGraph(cfg(), g.f), s, cfg(), validate(good(), LIM), null), (e: any) => e instanceof MetaError && /rejected a field/.test(e.message));
  assert.ok(g.calls.some((c) => c.method === "DELETE" && c.path === "C1"), "orphan campaign removed");
  const row = [...s.rows.values()][0]; assert.equal(row.status, "failed"); assert.match(String(row.last_error), /Invalid parameter/);
});
test("idempotent: same request id never creates a second set of Meta objects", async () => {
  const g = fakeGraph(); const s = memStore(); const gr = makeGraph(cfg(), g.f);
  await createAd(gr, s, cfg(), validate(good(), LIM), null); const before = posts(g.calls).length;
  const again = await createAd(gr, s, cfg(), validate(good(), LIM), null);
  assert.equal(again.duplicate, true); assert.equal(posts(g.calls).length, before); assert.equal(s.rows.size, 1);
});
test("account guards: non-INR and inactive accounts are refused before anything is saved", async () => {
  for (const o of [{ currency: "USD" }, { accountStatus: 2 }]) {
    const g = fakeGraph(o); const s = memStore();
    await assert.rejects(() => createAd(makeGraph(cfg(), g.f), s, cfg(), validate(good(), LIM), null), MetaError);
    assert.equal(s.rows.size, 0); assert.equal(posts(g.calls).length, 0);
  }
});
test("rate limit on a POST is retried; a server error on a POST is NOT (could double-create)", async () => {
  const g = fakeGraph({ fail: [{ re: /campaigns$/, times: 1, error: { code: 17, message: "rate" } }] }); const s = memStore();
  const r = await createAd(makeGraph(cfg(), g.f), s, cfg(), validate(good(), LIM), null);
  assert.equal(g.calls.filter((c) => c.path.endsWith("/campaigns")).length, 2); assert.equal(r.ad.status, "paused");
  const g2 = fakeGraph({ fail: [{ re: /campaigns$/, status: 500, error: { code: 2, message: "oops" } }] });
  await assert.rejects(() => createAd(makeGraph(cfg(), g2.f), memStore(), cfg(), validate({ ...good(), reqId: "3f2a9c1e-8b7d-4c5a-9e11-0a1b2c3d4e60" }, LIM), null));
  assert.equal(g2.calls.filter((c) => c.path.endsWith("/campaigns")).length, 1);
});
test("GET calls retry on transient failure; network errors become a clear message", async () => {
  const g = fakeGraph({ fail: [{ re: /^99887766$/, times: 2, status: 500, error: { code: 2, message: "tmp" } }] });
  const st = await connectionStatus(makeGraph(cfg(), g.f), cfg()); assert.equal(st.ok, true);
  const dead = makeGraph(cfg(), (async () => { throw new Error("boom"); }) as any);
  await assert.rejects(() => dead.get("x"), (e: any) => e.status === 504 && /Could not reach Meta/.test(e.message));
});
test("expired token gives an actionable message and the token never leaks", async () => {
  const g = fakeGraph({ fail: [{ re: /.*/, error: { code: 190, message: `Invalid OAuth access token ${TOKEN}` } }] });
  await assert.rejects(() => makeGraph(cfg(), g.f).get("me"), (e: any) => /expired or invalid/.test(e.message) && !e.message.includes(TOKEN));
});
test("appsecret_proof is a 64-char hex HMAC when META_APP_SECRET is set", async () => {
  const g = fakeGraph(); await makeGraph(cfg({ appSecret: "shh" }), g.f).get("me");
  assert.match(g.calls[0].p.get("appsecret_proof")!, /^[0-9a-f]{64}$/);
});
test("pause / resume / sync", async () => {
  const g = fakeGraph(); const s = memStore(); const gr = makeGraph(cfg(), g.f);
  const { ad } = await createAd(gr, s, cfg(), validate(good(), LIM), null);
  const p = await setStatus(gr, s, { ...ad, status: "active" }, "PAUSED"); assert.equal(p.status, "paused");
  const y = await syncAd(gr, s, ad); assert.equal(y.meta_status, "PENDING_REVIEW"); assert.equal(y.clicks, 45); assert.equal(y.spend_inr, 321.5); assert.equal(y.last_error, "Needs fix");
  await assert.rejects(() => setStatus(gr, s, { id: "x", req_id: "y", status: "failed" }, "ACTIVE"), /never created/);
});
test("config: missing, insecure site url, act_ prefix", () => {
  assert.deepEqual(cfgFromEnv(() => undefined).missing.sort(), ["META_ACCESS_TOKEN", "META_AD_ACCOUNT_ID", "META_PAGE_ID", "SITE_URL"]);
  const env = (o: Record<string, string>) => (k: string) => ({ META_ACCESS_TOKEN: "t", META_AD_ACCOUNT_ID: "act_123456789", META_PAGE_ID: "99887766", SITE_URL: "https://a.com/x", ...o } as any)[k];
  assert.ok(cfgFromEnv(env({ SITE_URL: "http://a.com" })).missing[0].startsWith("SITE_URL"));
  assert.ok(cfgFromEnv(env({ META_AD_ACCOUNT_ID: "abc" })).missing[0].startsWith("META_AD_ACCOUNT_ID"));
  const ok = cfgFromEnv(env({})); assert.equal(ok.cfg!.adAccountId, "123456789"); assert.equal(ok.cfg!.siteUrl, "https://a.com/x/"); assert.equal(ok.cfg!.maxDaily, 1000);
  assert.equal(adLink("https://a.com/x/", "abc"), "https://a.com/x/?src=meta&ad=abc");
});
