# Delivery Hiring – setup (about 15 minutes)

**New in v5:** post ads to Facebook and Instagram from `ads.html` (see `SETUP-META.md`), plus bug fixes (see `CHANGES.md`).
Existing v4 projects: run `migration_phase2.sql` once.

## 1. Create the Supabase project
1. Sign up at supabase.com and click **New project** (free plan is enough). Pick a region close to India (Mumbai / Singapore).
2. Open **SQL Editor > New query**, paste everything from `schema.sql`, click **Run**.

### Already have the old table? Upgrade instead
Run `migration_phase1.sql` (SQL Editor) once. It adds pincode, work type, consent, source, follow-up date and notes without touching existing rows.

## 2. Create recruiter logins
1. **Authentication > Sign In / Providers > Email**: turn **off** "Allow new users to sign up" (so only you can create recruiters).
2. **Authentication > Users > Add user**: enter the recruiter's email and password. Tick "Auto confirm user".

## 3. Connect the pages
1. **Project Settings > API**: copy the **Project URL** and the **anon public** key.
2. Paste both into `config.js`. (The anon key is meant to be public. Never put the `service_role` key in these files.)

## 4. Put it online
Upload this whole folder to any static host: Netlify (drag and drop the folder at app.netlify.com/drop), Cloudflare Pages, or GitHub Pages.
- Riders apply at: `https://your-site/`
- Recruiters sign in at: `https://your-site/admin.html`

## Poster and QR code
Open `https://your-site/poster.html`, confirm the website address, pick where the poster will be used (this adds `?src=` so you can see which poster brings riders), then **Download image** for WhatsApp or **Print**. Recruiters see the source on every application.

## Notes
- Riders can switch between Malayalam and English; answers are stored in English so reports stay consistent.
- A mobile number can apply only once (duplicate numbers are rejected).
- Row Level Security keeps applications private: the public can only submit, only signed-in recruiters can read or change them.
- The `status` check in `schema.sql` must match the status list in `admin.html` if you ever rename a stage.

## Install as an app (PWA)
Once the site is online over https, riders can add it to their phone like an app. On Android Chrome, an **Add to home screen** button appears on the form (or use the browser menu). On iPhone, open the link in Safari, tap Share, then **Add to Home Screen**. Recruiters can do the same from `/admin.html`.
