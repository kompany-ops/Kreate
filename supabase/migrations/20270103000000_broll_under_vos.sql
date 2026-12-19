-- B-roll is written under the VOs (Joe, 2026-12-18): a structured video's b-roll shot belongs to one
-- VO's beat on the shoot (and one section of it, for a beat with more to say), in the order it plays.
-- It's filmed on every channel with that VO, into raw/<channel>/b-roll/<VO code>/<beat>[-p<part>]/<NN>,
-- NN being the shot's number under that beat, which never changes, so reordering only changes the
-- recipes. A shot used under two VOs is one shot filmed together (film_group, as Film with… does).
-- There are no general product shots and no feature tags any more: the VO says what it's about.
-- Draft shoots move over below; shoots past draft keep their format beats' b-roll as it was.

alter table public.broll_shots
  add column body_template_id uuid references public.body_templates (id) on delete cascade,
  add column part smallint not null default 1 check (part >= 1),
  add column shot_number smallint check (shot_number >= 1);

comment on column public.broll_shots.body_template_id is 'The VO this shot plays under (its beat and part); null: a text video format''s shot, or an older shoot''s format-beat b-roll.';
comment on column public.broll_shots.part is 'The section of the VO''s beat it plays under (a beat with more to say: 2, 3…).';
comment on column public.broll_shots.shot_number is 'A VO shot''s number under its beat and part, never changed: its folder (b-roll/<VO>/<beat>/<NN>). position is the order it plays in.';
comment on column public.broll_shots.position is 'The order it plays in: a VO shot''s under its beat and part, a text format shot''s in its format (from 1).';

alter table public.broll_shots add constraint broll_shots_one_home
  check (body_template_id is null or (text_format_id is null and format_id is null));

create index broll_shots_body_template_idx on public.broll_shots (shoot_id, body_template_id, beat, part) where body_template_id is not null;
create unique index broll_shots_vo_number_key on public.broll_shots (shoot_id, body_template_id, beat, part, shot_number) where body_template_id is not null and shot_number is not null;

-- a VO's shots go when the VO comes off the shoot (its last item, for anyone, is removed)
create function private.drop_vo_broll() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.kind = 'body' and old.body_template_id is not null and not exists (
    select 1 from public.shoot_items other
    where other.shoot_id = old.shoot_id and other.body_template_id = old.body_template_id and other.id <> old.id
  ) then
    delete from public.broll_shots where shoot_id = old.shoot_id and body_template_id = old.body_template_id;
  end if;
  return old;
end $$;

create trigger drop_vo_broll after delete on public.shoot_items
  for each row execute function private.drop_vo_broll();

-- --- draft shoots move over ---------------------------------------------------------------------
-- Each format-beat shot goes under the first VO (by code) of its format with that beat (and, for a
-- feature's shot, about that feature), and a copy under each other such VO, all filmed together. A
-- library shot is copied with its clip ticked on each (a library shot is never filmed). Shots no VO
-- can take stay where they are, listed to remove; general product shots go.
do $$
declare
  s record;
  v record;
  first_vo uuid;
  grp uuid;
  copy_id uuid;
  n integer;
begin
  for s in
    select b.*, f.beats format_beats
    from public.broll_shots b
    join public.shoots sh on sh.id = b.shoot_id
    left join public.formats f on f.id = b.format_id
    where sh.status = 'draft' and b.text_format_id is null and b.body_template_id is null
    order by b.shoot_id, b.sort_order, b.created_at
  loop
    if s.format_id is null then
      delete from public.broll_shots where id = s.id;
      continue;
    end if;
    first_vo := null;
    grp := s.film_group;
    for v in
      select bt.id, min(i.code) code
      from public.shoot_items i
      join public.body_templates bt on bt.id = i.body_template_id
      where i.shoot_id = s.shoot_id and i.kind = 'body' and bt.format_id = s.format_id
        and s.beat = any (s.format_beats)
        and (s.feature_id is null or bt.feature_id = s.feature_id)
      group by bt.id
      order by min(i.code)
    loop
      select coalesce(max(position), 0) + 1 into n from public.broll_shots
      where shoot_id = s.shoot_id and body_template_id = v.id and beat = s.beat and part = 1;
      if first_vo is null then
        first_vo := v.id;
        update public.broll_shots
        set body_template_id = v.id, format_id = null, feature_id = null, part = 1, position = n, shot_number = n
        where id = s.id;
      else
        if not s.from_library and grp is null then
          grp := gen_random_uuid();
          update public.broll_shots set film_group = grp where id = s.id;
        end if;
        insert into public.broll_shots (org_id, shoot_id, channel_id, body_template_id, beat, part, position, shot_number,
          description, product_visible, from_library, film_group, sort_order, created_by)
        values (s.org_id, s.shoot_id, s.channel_id, v.id, s.beat, 1, n, n,
          s.description, s.product_visible, s.from_library, case when s.from_library then null else grp end, s.sort_order, s.created_by)
        returning id into copy_id;
        if s.from_library then
          insert into public.shoot_library_broll (org_id, shoot_id, shot_id, library_clip_id)
          select org_id, shoot_id, copy_id, library_clip_id from public.shoot_library_broll where shot_id = s.id;
        end if;
      end if;
    end loop;
  end loop;
end $$;
