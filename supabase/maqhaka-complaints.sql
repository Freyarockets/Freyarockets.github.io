-- Run this once in the Supabase SQL Editor.
-- Admin access is determined only by the trusted JWT app_metadata role.
create table if not exists public.maqhaka_complaints (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  name text not null default '',
  contact text not null default '',
  area text not null,
  category text not null,
  details text not null,
  status text not null default 'new' check (status in ('new', 'in_review', 'resolved')),
  photo_paths text[] not null default '{}'
);

alter table public.maqhaka_complaints enable row level security;
revoke all on public.maqhaka_complaints from anon, authenticated;
grant select, update on public.maqhaka_complaints to authenticated;

drop policy if exists "Maqhaka admins read complaints" on public.maqhaka_complaints;
create policy "Maqhaka admins read complaints"
  on public.maqhaka_complaints for select to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Maqhaka admins update complaints" on public.maqhaka_complaints;
create policy "Maqhaka admins update complaints"
  on public.maqhaka_complaints for update to authenticated
  using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin')
  with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- Private image bucket. The Edge Function uploads with the service-role key;
-- only authenticated users explicitly marked as admins can read stored images.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('maqhaka-complaint-photos', 'maqhaka-complaint-photos', false, 5242880,
        array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = 5242880,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp'];

drop policy if exists "Maqhaka admins read complaint photos" on storage.objects;
create policy "Maqhaka admins read complaint photos"
  on storage.objects for select to authenticated
  using (bucket_id = 'maqhaka-complaint-photos'
    and (auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

-- Fixed hourly window, keyed by an HMAC hash of the request IP (not the raw IP).
create table if not exists public.maqhaka_submission_limits (
  ip_hash text not null,
  window_start timestamptz not null,
  request_count integer not null,
  primary key (ip_hash, window_start)
);
alter table public.maqhaka_submission_limits enable row level security;
revoke all on public.maqhaka_submission_limits from public, anon, authenticated;

create or replace function public.consume_maqhaka_submission_limit(p_ip_hash text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_window timestamptz := date_trunc('hour', now());
  updated_count integer;
begin
  insert into public.maqhaka_submission_limits (ip_hash, window_start, request_count)
  values (p_ip_hash, current_window, 1)
  on conflict (ip_hash, window_start) do update
    set request_count = public.maqhaka_submission_limits.request_count + 1
  returning request_count into updated_count;
  return updated_count <= 5;
end;
$$;
revoke all on function public.consume_maqhaka_submission_limit(text) from public, anon, authenticated;
grant execute on function public.consume_maqhaka_submission_limit(text) to service_role;
