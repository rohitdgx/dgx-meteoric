-- Pay per editor per client. One editor can work for several clients at different rates.
-- Order used when a video is claimed or assigned:
--   1. this editor's pay for this client
--   2. the default editor pay in Settings

create table if not exists public.editor_rates (
  editor_id  uuid not null references public.profiles(id) on delete cascade,
  client_id  text not null references public.clients(id) on delete cascade,
  pay        numeric not null check (pay >= 0),
  updated_at timestamptz not null default now(),
  primary key (editor_id, client_id)
);
alter table public.editor_rates enable row level security;
drop policy if exists editor_rates_admin on public.editor_rates;
create policy editor_rates_admin on public.editor_rates for all to authenticated
  using (public.is_admin()) with check (public.is_admin());
drop policy if exists editor_rates_own on public.editor_rates;
create policy editor_rates_own on public.editor_rates for select to authenticated
  using (editor_id = auth.uid());
grant select, insert, update, delete on public.editor_rates to authenticated;

create or replace function public.pay_for(p_editor uuid, p_client text)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(
    (select pay from public.editor_rates where editor_id = p_editor and client_id = p_client),
    public.setting_num('editor_pay'));
$$;

-- Admin sets (or clears, with null) an editor's pay for one client.
-- Their unpaid videos for that client move to the new pay too.
create or replace function public.set_editor_rate(p_editor uuid, p_client text, p_pay numeric)
returns int language plpgsql security definer set search_path = public as $$
declare cnt int;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  if p_pay is null then
    delete from public.editor_rates where editor_id = p_editor and client_id = p_client;
  else
    if p_pay < 0 then raise exception 'Pay can''t be negative.'; end if;
    insert into public.editor_rates (editor_id, client_id, pay) values (p_editor, p_client, p_pay)
    on conflict (editor_id, client_id) do update set pay = excluded.pay, updated_at = now();
  end if;
  update public.assignments a
     set pay = public.pay_for(p_editor, p_client)
    from public.videos v
   where v.id = a.video_id and v.client_id = p_client
     and a.editor_id = p_editor and not a.editor_paid;
  get diagnostics cnt = row_count;
  return cnt;
end $$;
grant execute on function public.set_editor_rate(uuid, text, numeric) to authenticated;

-- Claiming and admin assigning now lock in the editor's pay for that client.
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
          public.pay_for(me.id, v.client_id))
  returning * into a;

  insert into public.events (assignment_id, kind, actor, actor_name)
  values (a.id, 'claimed', me.id, me.display_name);
  return a;
end $$;

create or replace function public.admin_assign(p_video text, p_editor uuid)
returns public.assignments language plpgsql security definer set search_path = public as $$
declare
  me public.profiles; ed public.profiles; v public.videos; a public.assignments;
begin
  if not public.is_admin() then raise exception 'Admins only.'; end if;
  select * into me from public.profiles where id = auth.uid();
  select * into ed from public.profiles where id = p_editor;
  if ed.id is null then raise exception 'Editor not found.'; end if;
  select * into v from public.videos where id = p_video;
  if v.id is null then raise exception 'Video not found.'; end if;
  if exists (select 1 from public.assignments where video_id = p_video) then
    raise exception 'This video is already assigned.';
  end if;
  insert into public.assignments (video_id, editor_id, editor_name, status, source, due_at, pay)
  values (p_video, ed.id, ed.display_name, 'claimed', 'admin',
          now() + make_interval(hours => coalesce(public.setting_num('claim_hours'), 24)::int),
          public.pay_for(ed.id, v.client_id))
  returning * into a;
  insert into public.events (assignment_id, kind, notes, actor, actor_name)
  values (a.id, 'assigned', 'Assigned to ' || ed.display_name, me.id, me.display_name);
  return a;
end $$;
