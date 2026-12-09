# v5 changes

## New
- `ads.html`: create, pause, resume and track Facebook + Instagram ads; cost per applicant.
- Edge Function `meta-ads` (token stays server-side), `migration_phase2.sql` (ads table, `ad_ref`).
- Applications from ads are tagged: source = facebook / instagram, plus the exact ad.

## Bugs fixed in v4
1. **Recruiter signed in on the same phone could not submit the rider form** (RLS rejected the signed-in role). The rider form now never uses a saved session.
2. **Admin list silently stopped at 1000 applications** (Supabase page limit). It now reads every page.
3. **Pasting +91 98765 43210 or 098765 43210 failed** (field cut at 10 characters). Numbers are normalised to 10 digits.
4. **Expired recruiter session** left a dead "Could not load" page. It now returns to the sign-in form.
5. **Failed status change** left the dropdown showing the unsaved value. It now reverts and says so.
6. **Service worker cache grew without limit** (one entry per `?src=...&ad=...` link). Cache key now ignores the query.
7. **Time stamps came from the rider's phone clock.** `created_at` and `consented_at` are now set by the database for public submissions.
8. **No limits on text sent by the public form.** Added length and district checks (NOT VALID: old rows are untouched).
9. **Bots**: hidden honeypot field added (they see "success", nothing is saved).

## Known gaps (not changed)
- Public form has no rate limit or CAPTCHA beyond the honeypot. If spam appears, add Cloudflare Turnstile.
- Any signed-in recruiter can read every application. Per-district recruiter access needs a `recruiters` table and new RLS policies.
- Deleting a rider's data on request is manual (Supabase table editor).

## Fix: Meta error 100/4834011
- Campaign creation now sends `is_adset_budget_sharing_enabled: false` (budget is set on the ad set, so Meta requires an explicit choice). Added a test for it. Edit: `supabase/functions/meta-ads/meta.ts`.
- Ads that already show **failed** stay failed. Create a new ad after redeploying the function.
