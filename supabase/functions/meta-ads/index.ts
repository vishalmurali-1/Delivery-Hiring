// Supabase Edge Function: the only place the Meta token lives. Called from ads.html by signed-in recruiters.
import { createClient } from "npm:@supabase/supabase-js@2.45.0";
import { cfgFromEnv, makeGraph, validate, createAd, setStatus, syncAd, connectionStatus, InputError, MetaError, type AdRow, type Store } from "./meta.ts";

const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
const env = (k: string) => Deno.env.get(k);
const num = (k: string, d: number) => { const n = Number(env(k)); return Number.isFinite(n) && n > 0 ? n : d; };

const db = createClient(env("SUPABASE_URL")!, env("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });

const store: Store = {
  async insertAd(row) {
    const ins = await db.from("ads").insert(row).select("*").single();
    if (!ins.error) return { row: ins.data as AdRow, existed: false };
    if (ins.error.code === "23505") {
      const ex = await db.from("ads").select("*").eq("req_id", row.req_id).single();
      if (ex.data) return { row: ex.data as AdRow, existed: true };
    }
    throw new Error("Database error: " + ins.error.message);
  },
  async updateAd(id, patch) {
    const u = await db.from("ads").update(patch).eq("id", id).select("*").single();
    if (u.error) throw new Error("Database error: " + u.error.message);
    return u.data as AdRow;
  },
};

async function activeDailyTotal(): Promise<number> {
  const r = await db.from("ads").select("daily_budget_inr").eq("status", "active").gt("end_at", new Date().toISOString());
  return (r.data ?? []).reduce((s: number, x: { daily_budget_inr: number }) => s + x.daily_budget_inr, 0);
}
async function loadAd(id: unknown): Promise<AdRow> {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new InputError({ id: "Bad ad id." });
  const r = await db.from("ads").select("*").eq("id", id).maybeSingle();
  if (!r.data) throw new MetaError("Ad not found.", { status: 404 });
  return r.data as AdRow;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!jwt) return json({ error: "Sign in first." }, 401);
  const { data: { user }, error: ue } = await db.auth.getUser(jwt); // anon-key JWTs have no user, so riders are rejected here
  if (ue || !user) return json({ error: "Session expired. Sign in again." }, 401);
  const allow = (env("ADS_ADMIN_EMAILS") ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (allow.length && !allow.includes((user.email ?? "").toLowerCase())) return json({ error: "Your account is not allowed to manage ads." }, 403);

  if (Number(req.headers.get("content-length") ?? 0) > 6_000_000) return json({ error: "Request too large." }, 413);
  let body: any; try { body = await req.json(); } catch { return json({ error: "Bad request." }, 400); }
  const action = String(body?.action ?? "");

  const { cfg, missing, warnings } = cfgFromEnv(env);
  if (!cfg) return action === "status" ? json({ configured: false, missing }) : json({ error: "Meta is not connected yet. Missing: " + missing.join(", ") }, 503);
  const graph = makeGraph(cfg);
  const maxActive = num("MAX_ACTIVE_DAILY_INR", 3000);

  try {
    switch (action) {
      case "status":
        return json({ ...(await connectionStatus(graph, cfg)), warnings, siteUrl: cfg.siteUrl, restricted: allow.length > 0,
          limits: { minDaily: cfg.minDaily, maxDaily: cfg.maxDaily, maxTotal: cfg.maxTotal, maxActive } });

      case "create": {
        const input = validate(body, cfg);
        const since = new Date(Date.now() - 3600_000).toISOString();
        const recent = await db.from("ads").select("id", { count: "exact", head: true }).eq("created_by", user.email ?? "").gte("created_at", since);
        if ((recent.count ?? 0) >= 10) return json({ error: "Too many ads created in the last hour. Wait a while." }, 429);
        if (input.mode === "live" && (await activeDailyTotal()) + input.dailyBudget > maxActive)
          return json({ error: `This would push total live daily spend above the safety limit of ₹${maxActive}. Pause another ad or save this one as paused.` }, 409);
        const r = await createAd(graph, store, cfg, input, user.email ?? null);
        return json(r, r.duplicate ? 200 : 201);
      }

      case "list": {
        const r = await db.from("ads").select("*").order("created_at", { ascending: false }).limit(30);
        if (r.error) throw new Error("Database error: " + r.error.message);
        const ads = [];
        for (const a of r.data ?? []) {
          const c = await db.from("applications").select("id", { count: "exact", head: true }).eq("ad_ref", a.id);
          ads.push({ ...a, applicants: c.count ?? 0 });
        }
        return json({ ads });
      }

      case "refresh": { // sync one ad (or the 8 newest) from Meta, at most once every 45 s each
        const rows = body.id ? [await loadAd(body.id)] : ((await db.from("ads").select("*").in("status", ["active", "paused"]).order("created_at", { ascending: false }).limit(8)).data ?? []) as AdRow[];
        const out: AdRow[] = []; const errors: string[] = [];
        for (const row of rows) {
          const last = row.last_synced_at ? Date.parse(String(row.last_synced_at)) : 0;
          if (!body.force && Date.now() - last < 45_000) { out.push(row); continue; }
          try { out.push(await syncAd(graph, store, row)); } catch (e) { errors.push((e as Error).message); out.push(row); }
        }
        return json({ ads: out, errors });
      }

      case "pause": case "resume": {
        const row = await loadAd(body.id);
        if (action === "resume") {
          if (row.end_at && Date.parse(String(row.end_at)) < Date.now()) return json({ error: "This ad has already ended. Create a new one." }, 409);
          if ((await activeDailyTotal()) + Number(row.daily_budget_inr) > maxActive && row.status !== "active")
            return json({ error: `Starting this would push live daily spend above the safety limit of ₹${maxActive}.` }, 409);
        }
        return json({ ad: await setStatus(graph, store, row, action === "resume" ? "ACTIVE" : "PAUSED") });
      }

      default: return json({ error: "Unknown action." }, 400);
    }
  } catch (e) {
    if (e instanceof InputError) return json({ error: e.message, fields: e.fields }, 400);
    if (e instanceof MetaError) return json({ error: e.message, code: e.code ?? null }, e.status);
    console.error("meta-ads failed:", e instanceof Error ? e.message : "unknown");
    return json({ error: "Something went wrong. Check the function logs." }, 500);
  }
});
