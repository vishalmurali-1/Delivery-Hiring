-- Run this once in Supabase: SQL Editor > New query > paste > Run

create table public.applications (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null,
  phone text not null unique check (phone ~ '^[6-9][0-9]{9}$'),
  district text not null,
  age int check (age between 18 and 65),
  bike text not null,
  licence text not null,
  experience text not null,
  shift text not null,
  job_type text not null default 'Any' check (job_type in ('Quick commerce','Last-mile','Any')),
  pincode text check (pincode ~ '^[0-9]{6}$'),
  consent boolean not null default false,
  consented_at timestamptz,
  source text,
  wants_female_recruiter boolean not null default false,
  follow_up_at date,
  notes text,
  last_contacted_at timestamptz,
  status text not null default 'New'
    check (status in ('New','Called','Interview','Hired','Rejected'))
);

alter table public.applications enable row level security;

-- Anyone (not signed in) can apply, but only as a New application with consent.
create policy "anyone can apply" on public.applications
  for insert to anon
  with check (status = 'New' and consent = true and follow_up_at is null and notes is null);

-- Only signed-in recruiters can read and update.
create policy "recruiters read" on public.applications
  for select to authenticated using (true);
create policy "recruiters update" on public.applications
  for update to authenticated using (true) with check (true);

-- ===== Phase 2 (Meta ads + hardening) =====

-- 1) Ads created from the app (written only by the meta-ads Edge Function, read by recruiters)
create table if not exists public.ads (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  req_id uuid not null unique,
  created_by text,
  name text not null,
  status text not null default 'creating' check (status in ('creating','paused','active','failed')),
  districts text[] not null default '{}',
  daily_budget_inr int not null check (daily_budget_inr between 1 and 100000),
  days int not null check (days between 1 and 30),
  headline text not null,
  primary_text text not null,
  start_at timestamptz,
  end_at timestamptz,
  link_url text,
  meta_campaign_id text,
  meta_adset_id text,
  meta_creative_id text,
  meta_ad_id text,
  meta_status text,
  last_error text,
  last_synced_at timestamptz,
  impressions int not null default 0,
  clicks int not null default 0,
  spend_inr numeric(12,2) not null default 0
);
alter table public.ads enable row level security;
drop policy if exists "recruiters read ads" on public.ads;
create policy "recruiters read ads" on public.ads for select to authenticated using (true);
-- No insert/update/delete policy on purpose: only the Edge Function (service role) can write.

-- 2) Which ad brought each rider
alter table public.applications add column if not exists ad_ref uuid;
create index if not exists applications_ad_ref_idx on public.applications (ad_ref);

-- 3) Data guards (NOT VALID = applies to new rows, never fails on old data)
do $$ begin
  alter table public.applications add constraint app_name_len check (char_length(name) between 1 and 100) not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.applications add constraint app_source_len check (source is null or char_length(source) <= 30) not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.applications add constraint app_notes_len check (notes is null or char_length(notes) <= 500) not valid;
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.applications add constraint app_district_ok check (district in ('Thiruvananthapuram','Kollam','Pathanamthitta','Alappuzha','Kottayam','Idukki','Ernakulam','Thrissur','Palakkad','Malappuram','Kozhikode','Wayanad','Kannur','Kasaragod')) not valid;
exception when duplicate_object then null; end $$;

-- 4) Server-side timestamps for public submissions (a rider's phone clock cannot back-date or fake consent time)
create or replace function public.applications_before_insert() returns trigger language plpgsql as $$
begin
  if auth.role() = 'anon' then
    new.created_at := now();
    new.consented_at := case when new.consent then now() else null end;
  end if;
  return new;
end $$;
drop trigger if exists applications_bi on public.applications;
create trigger applications_bi before insert on public.applications for each row execute function public.applications_before_insert();
