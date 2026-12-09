# Post job ads to Facebook and Instagram from the app

Recruiters open `/ads.html`, pick districts, budget, text and image, and press **Create ad**. The app creates the
campaign on Meta. Riders who tap the ad land on your form, and every application is tagged with the ad that brought it,
so `/ads.html` shows **cost per applicant**.

The Meta access token lives only in a Supabase Edge Function (`supabase/functions/meta-ads`). It is never in the website files.

You need: a Facebook Page you manage, a Meta Business portfolio (business.facebook.com), and an ad account in **INR** with a payment method.
Time: about 45 minutes the first time.

## 1. Database
Existing v4 project: run `migration_phase2.sql` once (Supabase SQL Editor). New project: `schema.sql` already includes it.

## 2. Meta app
1. developers.facebook.com > My Apps > Create app > use case **Create & manage ads with Marketing API**.
2. Settings > Basic: copy the **App secret** (used to sign every call).

## 3. System user token (does not expire when a person leaves)
1. business.facebook.com > Business settings > Users > **System users** > Add (role Admin), e.g. `hiring-app`.
2. **Add assets**: your Page (full control), your Ad account (manage), your App.
3. **Generate new token**: pick your app, tick `ads_management`, `ads_read`, `pages_read_engagement`, `business_management`. Expiry: Never if offered. Copy it now, it is shown once.
4. Find IDs: ad account id = Business settings > Accounts > Ad accounts (digits only). Page id = Business settings > Accounts > Pages.

## 4. Deploy the function (Supabase CLI)
```
npm i -g supabase
supabase login
supabase link --project-ref tdaftvetjfzqtrhabitx
supabase secrets set META_ACCESS_TOKEN=... META_AD_ACCOUNT_ID=... META_PAGE_ID=... \
  SITE_URL=https://YOUR-SITE/ META_APP_SECRET=... ADS_ADMIN_EMAILS=you@company.com
supabase functions deploy meta-ads
```
`SITE_URL` must be your live rider-form address (https). Optional: `META_IG_USER_ID` (Instagram account id, so the ad shows your Instagram name).

| Optional setting | Default | Meaning |
|---|---|---|
| MIN_DAILY_BUDGET_INR | 100 | smallest daily budget per ad |
| MAX_DAILY_BUDGET_INR | 1000 | largest daily budget per ad |
| MAX_TOTAL_BUDGET_INR | 10000 | daily budget × days, per ad |
| MAX_ACTIVE_DAILY_INR | 3000 | all live ads together, per day |
| META_GRAPH_VERSION | v25.0 | change if Meta retires a version |

`ADS_ADMIN_EMAILS` (comma separated) limits who can spend money. Leave it empty and every signed-in recruiter can.

## 5. Upload the website files again
`ads.html`, `index.html`, `admin.html`, `sw.js` changed. Drop the folder on Netlify again.

## 6. First test (spends nothing)
1. Open `/ads.html`. The top card must say **Connected to Meta** with your account and Page.
2. Create an ad: All Kerala, ₹100, 1 day, **Save paused**.
3. In Meta Ads Manager you should see a paused campaign with special ad category **Employment**.
4. Open the ad preview, tap through to the form, apply with a test number. `/admin.html` shows the source (facebook / instagram) and a **Meta ad** tag.
5. Back in `/ads.html` press **Resume** when you are happy. Meta reviews first (usually within a day).

## What the app does for safety
Daily and total budget limits; a cap on all live ads together; ads are always created paused first and started only after everything succeeded;
if any step fails the half-created campaign is deleted; pressing Create twice (or retrying after a dropped connection) cannot create two ads;
at most 10 ads per hour; Meta calls are signed with `appsecret_proof`; employment special ad category and country (IN) are always set; no gender targeting, ages 18 to 65.

## Troubleshooting
| You see | Do this |
|---|---|
| Meta is not connected yet. Missing: ... | set those secrets (step 4), deploy again |
| access token is expired or invalid | make a new system-user token, `supabase secrets set META_ACCESS_TOKEN=...` |
| lacks permission / Page not assigned | step 3.2: assign the Page and ad account to the system user |
| currency is ... INR only | the ad account must be in INR |
| Meta rejected a field: ... | copy the full message to your developer; it names the field |
| ad shows DISAPPROVED / WITH_ISSUES | the reason is on the ad card; edit the text or image and create a new ad |
| 401 / session expired | sign in again on `/admin.html` |

## Not included
Facebook Lead Ads (in-Facebook forms), video ads, editing a running ad (create a new one instead), non-INR accounts.
