-- DGX || Meteoric Boost: database schema for Supabase (free plan)
-- Run this whole file once in Supabase: SQL Editor -> New query -> paste -> Run.

-- gen_random_uuid() is built into Postgres 13+

-- ---------------------------------------------------------------
-- Settings (one row per key)
-- ---------------------------------------------------------------
create table if not exists public.settings (
  key   text primary key,
  value jsonb,
  updated_at timestamptz not null default now()
);

insert into public.settings (key, value) values
  ('editor_pay',      'null'::jsonb),          -- fixed pay per video, set later by admin
  ('late_cut_pct',    '10'::jsonb),            -- pay cut when first draft is late
  ('claim_hours',     '24'::jsonb),            -- time to deliver the first draft
  ('revision_hours',  '24'::jsonb),            -- time to deliver changes (no cut)
  ('admin_usernames', '["rohit","jashan"]'::jsonb),
  ('email_domain',    '"dgxhq.local"'::jsonb),
  ('last_sync',       'null'::jsonb)
on conflict (key) do nothing;

-- ---------------------------------------------------------------
-- People
-- ---------------------------------------------------------------
create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  username     text not null unique,
  display_name text not null,
  role         text not null default 'editor' check (role in ('admin','editor')),
  active       boolean not null default true,
  created_at   timestamptz not null default now()
);

-- Every new login gets a profile. Usernames listed in admin_usernames become admins.
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  uname text := lower(split_part(new.email, '@', 1));
  dname text := coalesce(new.raw_user_meta_data->>'display_name', initcap(uname));
  admins jsonb;
begin
  select value into admins from public.settings where key = 'admin_usernames';
  insert into public.profiles (id, username, display_name, role)
  values (new.id, uname, dname,
          case when admins ? uname then 'admin' else 'editor' end)
  on conflict (id) do nothing;

  -- Link videos imported from the old sheets to this editor's new login
  update public.assignments
     set editor_id = new.id
   where editor_id is null
     and lower(editor_name) = lower(dname);
  return new;
end $$;

create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles
                  where id = auth.uid() and role = 'admin' and active);
$$;

create or replace function public.setting_num(k text)
returns numeric language sql stable security definer set search_path = public as $$
  select case when jsonb_typeof(value) = 'number' then (value)::text::numeric end
    from public.settings where key = k;
$$;

-- ---------------------------------------------------------------
-- Clients and videos (filled by the portal sync)
-- ---------------------------------------------------------------
create table if not exists public.clients (
  id        text primary key,          -- same id as the Meteoric portal
  name      text not null,
  handle    text,
  archived  boolean not null default false,
  synced_at timestamptz
);

-- What each client pays per video. Admin-only table, editors never see it.
create table if not exists public.client_rates (
  client_id  text primary key references public.clients(id) on delete cascade,
  budget     numeric not null check (budget >= 0),
  updated_at timestamptz not null default now()
);

create table if not exists public.videos (
  id            text primary key,      -- same id as the Meteoric portal
  client_id     text not null references public.clients(id) on delete cascade,
  n             int,
  title         text not null,
  post_date     date,
  portal_status text,                  -- scripted / shot / qc / gl / posted / arch
  format        text,
  topic_on_top  text,
  script        text,
  caption       text,
  brand         text,
  raw_links     jsonb not null default '[]'::jsonb,   -- [{url, name}]
  ref_links     jsonb not null default '[]'::jsonb,   -- [{url, name}]
  portal_draft  text,
  brief         text,                  -- editor brief, written by admins, never overwritten by sync
  in_pool       boolean not null default true,       -- admin can hide a video from the pool
  synced_at     timestamptz
);
create index if not exists videos_client_idx on public.videos(client_id);
create index if not exists videos_date_idx on public.videos(post_date);

-- ---------------------------------------------------------------
-- Work: one assignment per video
-- ---------------------------------------------------------------
create table if not exists public.assignments (
  id                 uuid primary key default gen_random_uuid(),
  video_id           text not null unique references public.videos(id) on delete cascade,
  editor_id          uuid references public.profiles(id) on delete set null,
  editor_name        text not null,
  status             text not null default 'claimed'
                     check (status in ('claimed','submitted','with_client','changes','approved')),
  source             text not null default 'claim' check (source in ('claim','import','admin')),
  claimed_at         timestamptz not null default now(),
  due_at             timestamptz,
  first_submitted_at timestamptz,
  late               boolean not null default false,
  pay                numeric,          -- editor pay locked at claim time (null = use current setting)
  latest_link        text,
  latest_notes       text,             -- last change notes from admin
  rounds             int not null default 0,
  approved_at        timestamptz,
  client_paid        boolean not null default false,
  editor_paid        boolean not null default false
);
create index if not exists assignments_editor_idx on public.assignments(editor_id);

create table if not exists public.events (
  id            bigserial primary key,
  assignment_id uuid not null references public.assignments(id) on delete cascade,
  kind          text not null check (kind in ('claimed','submitted','green_light','changes','approved','released','assigned','imported')),
  link          text,
  notes         text,
  actor         uuid references public.profiles(id) on delete set null,
  actor_name    text,
  at            timestamptz not null default now()
);
create index if not exists events_assignment_idx on public.events(assignment_id);

-- Trigger has to be created after assignments exists
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------
-- Row level security
-- ---------------------------------------------------------------
alter table public.settings     enable row level security;
alter table public.profiles     enable row level security;
alter table public.clients      enable row level security;
alter table public.client_rates enable row level security;
alter table public.videos       enable row level security;
alter table public.assignments  enable row level security;
alter table public.events       enable row level security;

drop policy if exists settings_read  on public.settings;
drop policy if exists settings_write on public.settings;
create policy settings_read  on public.settings for select to authenticated using (true);
create policy settings_write on public.settings for all    to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists profiles_read  on public.profiles;
drop policy if exists profiles_write on public.profiles;
create policy profiles_read  on public.profiles for select to authenticated using (id = auth.uid() or public.is_admin());
create policy profiles_write on public.profiles for update to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists clients_read  on public.clients;
drop policy if exists clients_write on public.clients;
create policy clients_read  on public.clients for select to authenticated using (true);
create policy clients_write on public.clients for all    to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists rates_admin on public.client_rates;
create policy rates_admin on public.client_rates for all to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists videos_read  on public.videos;
drop policy if exists videos_write on public.videos;
create policy videos_read  on public.videos for select to authenticated using (true);
create policy videos_write on public.videos for all    to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists assignments_read  on public.assignments;
drop policy if exists assignments_write on public.assignments;
create policy assignments_read  on public.assignments for select to authenticated using (editor_id = auth.uid() or public.is_admin());
create policy assignments_write on public.assignments for all    to authenticated using (public.is_admin()) with check (public.is_admin());

drop policy if exists events_read  on public.events;
drop policy if exists events_write on public.events;
create policy events_read on public.events for select to authenticated using (
  public.is_admin() or exists (select 1 from public.assignments a where a.id = assignment_id and a.editor_id = auth.uid()));
create policy events_write on public.events for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------
-- Actions (all checks happen in the database, so nobody can skip them)
-- ---------------------------------------------------------------

-- Topic pool: videos nobody has claimed yet. Editors can't see other editors' work,
-- so this runs with elevated rights and returns only unclaimed videos.
create or replace function public.get_pool()
returns setof public.videos language sql stable security definer set search_path = public as $$
  select v.* from public.videos v
    join public.clients c on c.id = v.client_id and not c.archived
   where v.in_pool
     and coalesce(v.portal_status, '') not in ('qc','gl','posted','arch')
     and not exists (select 1 from public.assignments a where a.video_id = v.id)
     and auth.uid() is not null
     and exists (select 1 from public.profiles p where p.id = auth.uid() and p.active)
   order by v.post_date nulls last, v.client_id, v.n;
$$;

create or replace function public.claim_video(p_video text)
returns public.assignments language plpgsql security definer set search_path = public as $$
declare
  me public.profiles;
  v  public.videos;
  a  public.assignments;
begin
  select * into me from public.profiles where id = auth.uid();
  if me.id is null or not me.active then raise exception 'Your login is not active.'; end if;

  select * into v from public.videos where id = p_video for update;
  if v.id is null then raise exception 'Video not found.'; end if;
  if not v.in_pool or coalesce(v.portal_status,'') in ('qc','gl','posted','arch') then
    raise exception 'This video is not in the topic pool.';
  end if;
  if jsonb_array_length(coalesce(v.raw_links, '[]'::jsonb)) = 0 then
    raise exception 'Raw files for this video are not uploaded yet.';
  end if;
  if exists (select 1 from public.assignments where video_id = p_video) then
    raise exception 'Someone already claimed this video.';
  end if;

  insert into public.assignments (video_id, editor_id, editor_name, status, source, due_at, pay)
  values (p_video, me.id, me.display_name, 'claimed', 'claim',
          now() + make_interval(hours => coalesce(public.setting_num('claim_hours'), 24)::int),
          public.setting_num('editor_pay'))
  returning * into a;

  insert into public.events (assignment_id, kind, actor, actor_name)
  values (a.id, 'claimed', me.id, me.display_name);
  return a;
end $$;

create or replace function public.submit_draft(p_assignment uuid, p_link text, p_note text default null)
returns public.assignments language plpgsql security definer set search_path = public as $$
declare
  me public.profiles;
  a  public.assignments;
  clean text := btrim(coalesce(p_link, ''));
begin
  select * into me from public.profiles where id = auth.uid();
  select * into a from public.assignments where id = p_assignment for update;
  if a.id is null then raise exception 'Assignment not found.'; end if;
  if a.editor_id is distinct from me.id then raise exception 'This video is not assigned to you.'; end if;
  if a.status not in ('claimed','changes') then raise exception 'Nothing to submit right now.'; end if;
  if clean !~* '^https://([a-z0-9-]+\.)*(frame\.io|f\.io)(/|$)' then
    raise exception 'Paste a Frame.io link (frame.io or f.io).';
  end if;

  update public.assignments set
    status = 'submitted',
    latest_link = clean,
    rounds = rounds + 1,
    late = case when first_submitted_at is null and due_at is not null and now() > due_at then true else late end,
    first_submitted_at = coalesce(first_submitted_at, now())
  where id = p_assignment
  returning * into a;

  insert into public.events (assignment_id, kind, link, notes, actor, actor_name)
  values (a.id, 'submitted', clean, nullif(btrim(coalesce(p_note,'')), ''), me.id, me.display_name);
  return a;
end $$;

-- Admin review: green light (sent to client), changes (back to editor), approve (final)
create or replace function public.admin_review(p_assignment uuid, p_action text, p_notes text default null)
returns public.assignments language plpgsql security definer set search_path = public as $$
declare
  me public.profiles;
  a  public.assignments;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into me from public.profiles where id = auth.uid();
  select * into a from public.assignments where id = p_assignment for update;
  if a.id is null then raise exception 'Assignment not found.'; end if;

  if p_action = 'green_light' then
    update public.assignments set status = 'with_client' where id = a.id returning * into a;
  elsif p_action = 'changes' then
    if btrim(coalesce(p_notes,'')) = '' then raise exception 'Write the client''s changes for the editor.'; end if;
    update public.assignments set
      status = 'changes',
      latest_notes = btrim(p_notes),
      due_at = now() + make_interval(hours => coalesce(public.setting_num('revision_hours'), 24)::int)
    where id = a.id returning * into a;
  elsif p_action = 'approve' then
    update public.assignments set status = 'approved', approved_at = now() where id = a.id returning * into a;
  else
    raise exception 'Unknown action.';
  end if;

  insert into public.events (assignment_id, kind, notes, actor, actor_name)
  values (a.id, case p_action when 'approve' then 'approved' else p_action end,
          nullif(btrim(coalesce(p_notes,'')), ''), me.id, me.display_name);
  return a;
end $$;

-- Admin can hand a pool video to an editor directly
create or replace function public.admin_assign(p_video text, p_editor uuid)
returns public.assignments language plpgsql security definer set search_path = public as $$
declare
  me public.profiles; ed public.profiles; a public.assignments;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into me from public.profiles where id = auth.uid();
  select * into ed from public.profiles where id = p_editor;
  if ed.id is null then raise exception 'Editor not found.'; end if;
  if exists (select 1 from public.assignments where video_id = p_video) then
    raise exception 'This video is already assigned.';
  end if;
  insert into public.assignments (video_id, editor_id, editor_name, status, source, due_at, pay)
  values (p_video, ed.id, ed.display_name, 'claimed', 'admin',
          now() + make_interval(hours => coalesce(public.setting_num('claim_hours'), 24)::int),
          public.setting_num('editor_pay'))
  returning * into a;
  insert into public.events (assignment_id, kind, notes, actor, actor_name)
  values (a.id, 'assigned', 'Assigned to ' || ed.display_name, me.id, me.display_name);
  return a;
end $$;

-- Only an admin can take a video back. Editors can never hand a video back.
create or replace function public.admin_release(p_assignment uuid)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  delete from public.assignments where id = p_assignment;
end $$;

-- ---------------------------------------------------------------
-- Imported work from the old sheets, waiting for its video to sync
-- ---------------------------------------------------------------
create table if not exists public.pending_imports (
  id          bigserial primary key,
  client_id   text not null,
  n           int,
  title_like  text,
  editor_name text not null,
  status      text not null default 'claimed',
  client_paid boolean not null default false,
  done        boolean not null default false
);
alter table public.pending_imports enable row level security;
drop policy if exists imports_admin on public.pending_imports;
create policy imports_admin on public.pending_imports for all to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.apply_pending_imports()
returns int language plpgsql security definer set search_path = public as $$
declare
  r record; v public.videos; ed public.profiles; a public.assignments; cnt int := 0;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'Admins only.'; end if;
  for r in select * from public.pending_imports where not done loop
    select * into v from public.videos
     where client_id = r.client_id
       and ((r.n is not null and n = r.n) or (r.title_like is not null and title ilike r.title_like))
     order by post_date limit 1;
    continue when v.id is null;
    if not exists (select 1 from public.assignments where video_id = v.id) then
      select * into ed from public.profiles where lower(display_name) = lower(r.editor_name) limit 1;
      insert into public.assignments (video_id, editor_id, editor_name, status, source, due_at, client_paid,
                                      first_submitted_at, rounds)
      values (v.id, ed.id, r.editor_name, r.status, 'import', null, r.client_paid,
              case when r.status <> 'claimed' then now() end,
              case when r.status <> 'claimed' then 1 else 0 end)
      returning * into a;
      insert into public.events (assignment_id, kind, notes, actor_name)
      values (a.id, 'imported', 'Imported from the Google Sheet', 'System');
      cnt := cnt + 1;
    end if;
    update public.pending_imports set done = true where id = r.id;
  end loop;
  return cnt;
end $$;

grant execute on function public.get_pool() to authenticated;
grant execute on function public.claim_video(text) to authenticated;
grant execute on function public.submit_draft(uuid, text, text) to authenticated;
grant execute on function public.admin_review(uuid, text, text) to authenticated;
grant execute on function public.admin_assign(text, uuid) to authenticated;
grant execute on function public.admin_release(uuid) to authenticated;
grant execute on function public.apply_pending_imports() to authenticated;
