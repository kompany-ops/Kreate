-- Library clips are shots of their own (Joe, 2026-12-11): adding clips from a beat's library picker
-- adds one b-roll shot per clip under that beat, as if it had been added to the list by hand, with the
-- clip's description and its tick (shoot_library_broll) on it. Such a shot is never filmed: the
-- checklist and the calculator leave it out, and the plan hands Klip the clip as before.

alter table public.broll_shots add column from_library boolean not null default false;
comment on column public.broll_shots.from_library is 'A shot that is a library clip (its shoot_library_broll tick): never filmed, left off the checklist.';

-- shots on draft shoots that had library clips ticked on them: each clip becomes its own shot under
-- the same beat, and the written shot stays as it was, to film (a Live shoot keeps what it planned)
do $$
declare
  t record;
  new_shot uuid;
begin
  for t in
    select tick.id tick_id, tick.library_clip_id, b.shoot_id, b.org_id, b.format_id, b.beat, b.text_format_id, c.description, c.product_visible,
      (select max(sort_order) from public.broll_shots o where o.shoot_id = b.shoot_id) + row_number() over (partition by b.shoot_id order by b.sort_order, tick.id) sort_order
    from public.shoot_library_broll tick
    join public.broll_shots b on b.id = tick.shot_id
    join public.shoots s on s.id = b.shoot_id
    join public.broll_library c on c.id = tick.library_clip_id
    where s.status = 'draft' and b.text_format_id is null and not b.from_library
  loop
    insert into public.broll_shots (org_id, shoot_id, channel_id, format_id, beat, description, product_visible, from_library, sort_order)
    values (t.org_id, t.shoot_id, null, t.format_id, t.beat, t.description, t.product_visible, true, t.sort_order)
    returning id into new_shot;
    update public.shoot_library_broll set shot_id = new_shot where id = t.tick_id;
  end loop;
end $$;
