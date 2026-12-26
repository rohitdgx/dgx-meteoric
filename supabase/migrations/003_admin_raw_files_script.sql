-- Admins can add raw file links and a script when the portal has none.
-- They live in their own columns, so the portal sync never overwrites them.
alter table public.videos add column if not exists extra_raw_links jsonb not null default '[]'::jsonb;
alter table public.videos add column if not exists script_override text;

-- A video counts as having footage if the portal or an admin added raw files.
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
  if jsonb_array_length(coalesce(v.raw_links, '[]'::jsonb)) + jsonb_array_length(coalesce(v.extra_raw_links, '[]'::jsonb)) = 0 then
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

select count(*) filter (where extra_raw_links is not null) as videos_ready from public.videos;
