-- Assign videos to editors as written in the client Google Sheets (26 Dec 2026).
-- Editors without a login yet keep their name; their videos join their login when it's created
-- with the same name (Akash, Ace, Prince, Dave, Govardhan, Vex, Tanish, Anurag, Kaushal, Jitendar).

-- Start the import list over.
delete from public.assignments where source = 'import';
delete from public.pending_imports;

insert into public.pending_imports (client_id, n, title_like, editor_name, status, client_paid) values
  -- Karan (sheet has topics, no V numbers)
  ('karan', 48,   null,                              'Akash',     'approved', true),
  ('karan', null, '%MoroMaa%',                        'Ace',       'approved', true),
  ('karan', null, '%Not every founder deserves%',     'Prince',    'approved', true),
  ('karan', null, '%Creatives are the new targeting%','Dave',      'claimed',  false),
  ('karan', null, '%Influencer marketing%',           'Prince',    'claimed',  false),
  ('karan', null, '%first five minutes%',             'Ace',       'claimed',  false),
  ('karan', null, '%stopped building products%',      'Prince',    'claimed',  false),
  ('karan', null, '%Every UGC on Instagram%',         'Govardhan', 'claimed',  false),
  ('karan', null, '%Stuck at the same revenue%',      'Vex',       'claimed',  false),
  ('karan', null, '%100 Cr brand%',                   'Ace',       'claimed',  false),
  -- Gems and Art Plaza
  ('gems', 1, null, 'Akash', 'approved', true),
  ('gems', 2, null, 'Akash', 'approved', true),
  ('gems', 3, null, 'Akash', 'claimed',  false),
  ('gems', 5, null, 'Akash', 'claimed',  false),
  ('gems', 6, null, 'Akash', 'claimed',  false),
  -- Shaurya
  ('shaurya', 2, null, 'Vex',    'claimed', false),
  ('shaurya', 3, null, 'Tanish', 'claimed', false),
  -- Daksh and Shivam
  ('daksh', 3, null, 'Tanish', 'claimed', false),
  ('daksh', 4, null, 'Anurag', 'claimed', false),
  -- Gotoco (Kanchana and Briana)
  ('kanchana', 4,  null, 'Kaushal',   'claimed', false),
  ('kanchana', 15, null, 'Jitendar',  'claimed', false),
  ('kanchana', 14, null, 'Govardhan', 'claimed', false);

-- Videos parked earlier go back to normal; assigned ones stay out of the pool on their own.
update public.videos set in_pool = true where in_pool = false;

select public.apply_pending_imports() as assigned_now;

-- The 5 videos the client already paid for: the editors were paid too.
update public.assignments set editor_paid = true where client_paid;

-- Link to editor logins that already exist with the same name.
update public.assignments a set editor_id = p.id
  from public.profiles p
 where a.editor_id is null and lower(p.display_name) = lower(a.editor_name);

select (select count(*) from public.assignments) as assignments,
       (select count(*) from public.assignments where editor_paid) as already_paid,
       (select string_agg(coalesce(client_id || ' ' || coalesce(n::text, title_like), ''), ', ')
          from public.pending_imports where not done) as not_matched;
