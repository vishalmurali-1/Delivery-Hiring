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
