// Meta (Facebook + Instagram) Marketing API logic for Kerala delivery-rider job ads.
// Pure module: no Deno or Supabase imports, so it runs under Deno (Edge Function) and Node (tests).

export const DISTRICTS: Record<string, [number, number]> = {
  "Thiruvananthapuram": [8.5241, 76.9366], "Kollam": [8.8932, 76.6141], "Pathanamthitta": [9.2648, 76.787],
  "Alappuzha": [9.4981, 76.3388], "Kottayam": [9.5916, 76.5222], "Idukki": [9.8494, 76.9686],
  "Ernakulam": [9.9312, 76.2673], "Thrissur": [10.5276, 76.2144], "Palakkad": [10.7867, 76.6548],
  "Malappuram": [11.051, 76.0711], "Kozhikode": [11.2588, 75.7804], "Wayanad": [11.6103, 76.083],
  "Kannur": [11.8745, 75.3704], "Kasaragod": [12.4996, 74.9869],
};
export const RADIUS_KM = 30; // special ad categories restrict small radius targeting; stay well above 15 miles (24 km)

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
export interface Cfg {
  token: string; adAccountId: string; pageId: string; siteUrl: string; version: string;
  appSecret?: string; igUserId?: string; base?: string; timeoutMs?: number;
  minDaily: number; maxDaily: number; maxTotal: number;
  sleep?: (ms: number) => Promise<void>; now?: () => number;
}
export interface AdInput {
  reqId: string; label: string; districts: string[]; dailyBudget: number; days: number;
  headline: string; text: string; imageB64: string; mode: "paused" | "live";
}
export interface AdRow { id: string; req_id: string; status: string; [k: string]: unknown }
export interface Store {
  insertAd(row: Record<string, unknown>): Promise<{ row: AdRow; existed: boolean }>;
  updateAd(id: string, patch: Record<string, unknown>): Promise<AdRow>;
}

export class MetaError extends Error {
  status: number; code?: number; subcode?: number; trace?: string;
  constructor(message: string, o: { status?: number; code?: number; subcode?: number; trace?: string } = {}) {
    super(message); this.name = "MetaError"; this.status = o.status ?? 502; this.code = o.code; this.subcode = o.subcode; this.trace = o.trace;
  }
}
export class InputError extends Error {
  fields: Record<string, string>;
  constructor(fields: Record<string, string>) { super("Invalid input: " + Object.values(fields).join(" ")); this.name = "InputError"; this.fields = fields; }
}

/* ---------- config ---------- */
export function cfgFromEnv(get: (k: string) => string | undefined): { cfg: Cfg | null; missing: string[]; warnings: string[] } {
  const need = ["META_ACCESS_TOKEN", "META_AD_ACCOUNT_ID", "META_PAGE_ID", "SITE_URL"];
  const missing = need.filter((k) => !(get(k) ?? "").trim());
  const warnings: string[] = [];
  if (missing.length) return { cfg: null, missing, warnings };
  const num = (k: string, d: number) => { const n = Number(get(k)); return Number.isFinite(n) && n > 0 ? n : d; };
  const acct = String(get("META_AD_ACCOUNT_ID")).trim().replace(/^act_/i, "");
  if (!/^\d{5,20}$/.test(acct)) missing.push("META_AD_ACCOUNT_ID (digits only)");
  const page = String(get("META_PAGE_ID")).trim();
  if (!/^\d{5,25}$/.test(page)) missing.push("META_PAGE_ID (digits only)");
  let site = String(get("SITE_URL")).trim();
  try { const u = new URL(site); if (u.protocol !== "https:") throw 0; site = u.origin + (u.pathname.endsWith("/") ? u.pathname : u.pathname + "/"); } catch { missing.push("SITE_URL (must start with https://)"); }
  if (missing.length) return { cfg: null, missing, warnings };
  if (!get("META_APP_SECRET")) warnings.push("META_APP_SECRET not set: calls are not signed with appsecret_proof.");
  return {
    cfg: {
      token: String(get("META_ACCESS_TOKEN")).trim(), adAccountId: acct, pageId: page, siteUrl: site,
      version: (get("META_GRAPH_VERSION") || "v25.0").trim(), appSecret: get("META_APP_SECRET")?.trim() || undefined,
      igUserId: get("META_IG_USER_ID")?.trim() || undefined,
      minDaily: num("MIN_DAILY_BUDGET_INR", 100), maxDaily: num("MAX_DAILY_BUDGET_INR", 1000), maxTotal: num("MAX_TOTAL_BUDGET_INR", 10000),
    }, missing, warnings,
  };
}

/* ---------- Graph client ---------- */
const RATE = new Set([4, 17, 32, 613, 80004]);
const TRANSIENT = new Set([1, 2, ...RATE]);

export function friendly(code?: number, sub?: number, msg = ""): string {
  if (code === 190) return "Meta access token is expired or invalid. Create a new system-user token and update META_ACCESS_TOKEN.";
  if (code === 10 || code === 200 || code === 294 || code === 3) return "Meta token lacks permission, or the Page / ad account is not assigned to the system user (needs ads_management and Page access).";
  if (code !== undefined && RATE.has(code)) return "Meta rate limit reached. Wait a few minutes and try again.";
  if (code === 368 || code === 1487851) return "Meta blocked this request (policy or restriction on the account).";
  if (code === 100) return "Meta rejected a field: " + msg;
  return msg || "Meta returned an error.";
}

export function makeGraph(cfg: Cfg, f: FetchFn = fetch) {
  const root = `${cfg.base ?? "https://graph.facebook.com"}/${cfg.version}`;
  const sleep = cfg.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let proof: string | null = null;
  const redact = (s: string) => s.split(cfg.token).join("***");
  async function getProof(): Promise<string | null> {
    if (!cfg.appSecret) return null;
    if (proof) return proof;
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", enc.encode(cfg.appSecret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const sig = await crypto.subtle.sign("HMAC", key, enc.encode(cfg.token));
    proof = [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
    return proof;
  }
  async function call(method: "GET" | "POST" | "DELETE", path: string, params: Record<string, unknown> = {}) {
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null) p.set(k, typeof v === "string" ? v : JSON.stringify(v));
    p.set("access_token", cfg.token);
    const pr = await getProof(); if (pr) p.set("appsecret_proof", pr);
    const url = `${root}/${path.replace(/^\//, "")}`;
    const safeToRetryAll = method === "GET";
    for (let attempt = 0; ; attempt++) {
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), cfg.timeoutMs ?? 25000);
      let res: Response;
      try {
        res = method === "POST" ? await f(url, { method, body: p, signal: ctl.signal }) : await f(`${url}?${p}`, { method, signal: ctl.signal });
      } catch {
        clearTimeout(timer);
        if (safeToRetryAll && attempt < 2) { await sleep(300 * 2 ** attempt); continue; }
        throw new MetaError("Could not reach Meta (network or timeout). Try again.", { status: 504 });
      }
      clearTimeout(timer);
      let data: any = null; try { data = await res.json(); } catch { /* non-JSON */ }
      if (res.ok && data && !data.error) return data;
      const e = data?.error ?? {};
      const retry = (e.code !== undefined && RATE.has(e.code)) || (safeToRetryAll && (res.status >= 500 || TRANSIENT.has(e.code)));
      if (retry && attempt < 2) { await sleep(500 * 2 ** attempt); continue; }
      const detail = e.error_user_msg || e.message || "";
      throw new MetaError(redact(friendly(e.code, e.error_subcode, detail) + (e.code ? ` (Meta code ${e.code}${e.error_subcode ? "/" + e.error_subcode : ""})` : "")),
        { status: res.status >= 500 ? 502 : 400, code: e.code, subcode: e.error_subcode, trace: e.fbtrace_id });
    }
  }
  return {
    get: (path: string, params?: Record<string, unknown>) => call("GET", path, params),
    post: (path: string, params?: Record<string, unknown>) => call("POST", path, params),
    del: (path: string) => call("DELETE", path),
  };
}
export type Graph = ReturnType<typeof makeGraph>;

/* ---------- validation ---------- */
const clean = (s: unknown, keepNewlines = false) =>
  String(s ?? "").normalize("NFC").replace(keepNewlines ? /[\u0000-\u0009\u000b-\u001f\u007f]/g : /[\u0000-\u001f\u007f]/g, "").replace(/[ \t]+/g, " ").trim();

export function validate(raw: any, lim: Pick<Cfg, "minDaily" | "maxDaily" | "maxTotal">): AdInput {
  const err: Record<string, string> = {};
  const r = raw && typeof raw === "object" ? raw : {};
  const reqId = String(r.reqId ?? "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(reqId)) err.reqId = "Missing request id. Reload the page.";
  let districts: string[] = [];
  if (r.districts !== undefined && !Array.isArray(r.districts)) err.districts = "Districts must be a list.";
  else if (Array.isArray(r.districts)) {
    districts = [...new Set(r.districts.map((d: unknown) => String(d)))] as string[];
    if (districts.some((d) => !(d in DISTRICTS))) err.districts = "Unknown district.";
  }
  if (r.allKerala === true) districts = [];
  const dailyBudget = Number(r.dailyBudget), days = Number(r.days);
  if (!Number.isInteger(dailyBudget) || dailyBudget < lim.minDaily || dailyBudget > lim.maxDaily) err.dailyBudget = `Daily budget must be a whole number from ₹${lim.minDaily} to ₹${lim.maxDaily}.`;
  if (!Number.isInteger(days) || days < 1 || days > 30) err.days = "Days must be from 1 to 30.";
  if (!err.dailyBudget && !err.days && dailyBudget * days > lim.maxTotal) err.days = `Total spend ₹${dailyBudget * days} is above the safety limit ₹${lim.maxTotal}.`;
  const headline = clean(r.headline), text = clean(r.text, true), label = clean(r.label).slice(0, 60);
  if (headline.length < 3 || headline.length > 40) err.headline = "Headline must be 3 to 40 characters.";
  if (text.length < 10 || text.length > 300) err.text = "Ad text must be 10 to 300 characters.";
  let imageB64 = String(r.imageB64 ?? "").replace(/^data:image\/[a-z]+;base64,/i, "").replace(/\s/g, "");
  if (!imageB64 || imageB64.length > 4_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(imageB64)) err.image = "Add an image (JPEG or PNG, under about 3 MB).";
  else {
    let head = ""; try { head = atob(imageB64.slice(0, 16)); } catch { /* handled below */ }
    const jpg = head.charCodeAt(0) === 0xff && head.charCodeAt(1) === 0xd8 && head.charCodeAt(2) === 0xff;
    const png = head.startsWith("\x89PNG");
    if (!jpg && !png) err.image = "The image must be a real JPEG or PNG file.";
  }
  const mode = r.mode === "live" ? "live" : r.mode === "paused" ? "paused" : null;
  if (!mode) err.mode = "Choose 'live' or 'paused'.";
  if (Object.keys(err).length) throw new InputError(err);
  return { reqId, label, districts, dailyBudget, days, headline, text, imageB64, mode: mode as "live" | "paused" };
}

/* ---------- building blocks ---------- */
export function buildTargeting(districts: string[], keralaKey: string | null) {
  const geo = districts.length
    ? { custom_locations: districts.map((d) => ({ latitude: DISTRICTS[d][0], longitude: DISTRICTS[d][1], radius: RADIUS_KM, distance_unit: "kilometer" })) }
    : { regions: [{ key: keralaKey }] };
  return {
    geo_locations: { ...geo, location_types: ["home", "recent"] },
    age_min: 18, age_max: 65, // employment ads: no gender or narrow age targeting
    publisher_platforms: ["facebook", "instagram"],
    targeting_automation: { advantage_audience: 0 },
  };
}
export function adLink(siteUrl: string, adId: string): string {
  const u = new URL(siteUrl); u.searchParams.set("src", "meta"); u.searchParams.set("ad", adId); return u.toString();
}

export async function checkAccount(graph: Graph, cfg: Cfg) {
  const a = await graph.get(`act_${cfg.adAccountId}`, { fields: "name,currency,account_status,disable_reason" });
  return { name: String(a.name ?? ""), currency: String(a.currency ?? ""), accountStatus: Number(a.account_status), disableReason: a.disable_reason };
}
async function keralaKey(graph: Graph): Promise<string> {
  const r = await graph.get("search", { type: "adgeolocation", location_types: ["region"], q: "Kerala", country_code: "IN", limit: 10 });
  const hit = (r.data ?? []).find((x: any) => String(x.name).toLowerCase() === "kerala" && (x.country_code ?? "IN") === "IN");
  if (!hit?.key) throw new MetaError("Could not find Kerala in Meta's location list.", { status: 502 });
  return String(hit.key);
}
export async function connectionStatus(graph: Graph, cfg: Cfg) {
  const out: Record<string, unknown> = { configured: true, problems: [] as string[] };
  const problems = out.problems as string[];
  try {
    const a = await checkAccount(graph, cfg);
    out.account = a;
    if (a.currency !== "INR") problems.push(`Ad account currency is ${a.currency || "unknown"}; this app supports INR only.`);
    if (a.accountStatus !== 1) problems.push(`Ad account is not active (status ${a.accountStatus}). Check Ads Manager.`);
  } catch (e) { problems.push((e as Error).message); }
  try { const p = await graph.get(cfg.pageId, { fields: "name" }); out.page = { name: String(p.name ?? "") }; }
  catch (e) { problems.push("Facebook Page check failed: " + (e as Error).message); }
  out.ok = problems.length === 0;
  return out;
}

/* ---------- create ad (campaign + ad set + creative + ad) ---------- */
export async function createAd(graph: Graph, store: Store, cfg: Cfg, input: AdInput, userEmail: string | null) {
  const now = cfg.now ?? Date.now;
  const acct = await checkAccount(graph, cfg);
  if (acct.currency !== "INR") throw new MetaError(`Ad account currency is ${acct.currency || "unknown"}. This app supports INR only.`, { status: 409 });
  if (acct.accountStatus !== 1) throw new MetaError("The ad account is not active. Fix it in Meta Ads Manager first.", { status: 409 });

  const start = new Date(now() + 10 * 60_000), end = new Date(start.getTime() + input.days * 86_400_000);
  const where = input.districts.length ? input.districts.join(", ") : "All Kerala";
  const base = input.label || `Delivery riders – ${where.length > 40 ? input.districts.length + " districts" : where}`;
  const { row, existed } = await store.insertAd({
    req_id: input.reqId, name: base, status: "creating", districts: input.districts, daily_budget_inr: input.dailyBudget, days: input.days,
    headline: input.headline, primary_text: input.text, start_at: start.toISOString(), end_at: end.toISOString(), created_by: userEmail,
  });
  if (existed) return { ad: row, duplicate: true };

  const created: { campaign?: string; adset?: string; creative?: string; ad?: string } = {};
  try {
    const targeting = buildTargeting(input.districts, input.districts.length ? null : await keralaKey(graph));
    const img = await graph.post(`act_${cfg.adAccountId}/adimages`, { bytes: input.imageB64 });
    const first = Object.values(img.images ?? {})[0] as any;
    if (!first?.hash) throw new MetaError("Meta did not accept the image. Try a different JPEG or PNG.", { status: 400 });

    const tag = `${base} #${row.id.slice(0, 8)}`;
    created.campaign = (await graph.post(`act_${cfg.adAccountId}/campaigns`, {
      name: tag, objective: "OUTCOME_TRAFFIC", status: "PAUSED", buying_type: "AUCTION",
      special_ad_categories: ["EMPLOYMENT"], special_ad_category_country: ["IN"],
      // Budget lives on the ad set, so Meta requires an explicit choice here (error 100/4834011). false = no budget sharing between ad sets.
      is_adset_budget_sharing_enabled: false,
    })).id;
    await store.updateAd(row.id, { meta_campaign_id: created.campaign });

    created.adset = (await graph.post(`act_${cfg.adAccountId}/adsets`, {
      name: tag, campaign_id: created.campaign, daily_budget: input.dailyBudget * 100, billing_event: "IMPRESSIONS",
      optimization_goal: "LINK_CLICKS", bid_strategy: "LOWEST_COST_WITHOUT_CAP", destination_type: "WEBSITE",
      targeting, start_time: start.toISOString(), end_time: end.toISOString(), status: "PAUSED",
    })).id;
    await store.updateAd(row.id, { meta_adset_id: created.adset });

    const link = adLink(cfg.siteUrl, row.id);
    created.creative = (await graph.post(`act_${cfg.adAccountId}/adcreatives`, {
      name: tag, url_tags: "ps={{site_source_name}}", ...(cfg.igUserId ? { instagram_user_id: cfg.igUserId } : {}),
      object_story_spec: { page_id: cfg.pageId, link_data: {
        image_hash: first.hash, link, message: input.text, name: input.headline,
        call_to_action: { type: "APPLY_NOW", value: { link } },
      } },
    })).id;
    created.ad = (await graph.post(`act_${cfg.adAccountId}/ads`, {
      name: tag, adset_id: created.adset, creative: { creative_id: created.creative }, status: "PAUSED",
    })).id;
    let updated = await store.updateAd(row.id, { meta_creative_id: created.creative, meta_ad_id: created.ad, status: "paused", link_url: link });
    if (input.mode === "live") {
      try { updated = await setStatus(graph, store, updated, "ACTIVE"); }
      catch (e) { updated = await store.updateAd(row.id, { last_error: "Created but could not start: " + (e as Error).message }); }
    }
    return { ad: updated, duplicate: false };
  } catch (e) {
    if (created.campaign) { try { await graph.del(created.campaign); } catch { /* best effort cleanup */ } }
    const msg = e instanceof Error ? e.message : String(e);
    await store.updateAd(row.id, { status: "failed", last_error: msg.slice(0, 500) }).catch(() => {});
    throw e;
  }
}

/* ---------- pause / resume / sync ---------- */
export async function setStatus(graph: Graph, store: Store, row: AdRow, to: "ACTIVE" | "PAUSED"): Promise<AdRow> {
  if (!row.meta_ad_id) throw new MetaError("This ad was never created on Meta.", { status: 409 });
  const ids = to === "ACTIVE" ? [row.meta_campaign_id, row.meta_adset_id, row.meta_ad_id] : [row.meta_ad_id, row.meta_adset_id, row.meta_campaign_id];
  for (const id of ids) if (id) await graph.post(String(id), { status: to });
  return store.updateAd(row.id, { status: to === "ACTIVE" ? "active" : "paused", last_error: null });
}

export async function syncAd(graph: Graph, store: Store, row: AdRow): Promise<AdRow> {
  if (!row.meta_ad_id) return row;
  const patch: Record<string, unknown> = { last_synced_at: new Date().toISOString() };
  const a = await graph.get(String(row.meta_ad_id), { fields: "effective_status,issues_info" });
  patch.meta_status = String(a.effective_status ?? "");
  const issues = Array.isArray(a.issues_info) ? a.issues_info.map((i: any) => i.error_summary || i.error_message).filter(Boolean).slice(0, 2).join(" | ") : "";
  patch.last_error = issues || null;
  const ins = await graph.get(`${row.meta_ad_id}/insights`, { fields: "impressions,clicks,spend,reach", date_preset: "maximum" });
  const d = ins.data?.[0];
  patch.impressions = d ? Number(d.impressions) || 0 : 0; patch.clicks = d ? Number(d.clicks) || 0 : 0; patch.spend_inr = d ? Number(d.spend) || 0 : 0;
  return store.updateAd(row.id, patch);
}
