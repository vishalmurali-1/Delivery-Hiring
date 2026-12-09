-- Phase 1 upgrade. Run once in Supabase: SQL Editor > New query > paste > Run
-- Safe for your existing data (old rows keep working).

alter table public.applications
  add column if not exists job_type text not null default 'Any'
    check (job_type in ('Quick commerce','Last-mile','Any')),
  add column if not exists pincode text check (pincode ~ '^[0-9]{6}$'),
  add column if not exists consent boolean not null default false,
  add column if not exists consented_at timestamptz,
  add column if not exists source text,
  add column if not exists wants_female_recruiter boolean not null default false,
  add column if not exists follow_up_at date,
  add column if not exists notes text,
  add column if not exists last_contacted_at timestamptz;

drop policy if exists "anyone can apply" on public.applications;
create policy "anyone can apply" on public.applications
  for insert to anon
  with check (status = 'New' and consent = true and follow_up_at is null and notes is null);
