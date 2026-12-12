-- Filming shots together (Joe, 2026-12-12): b-roll shots stay their own shots in the planner (each
-- keeps its beat, format and feature), but shots in one film group show on the checklist as one card,
-- and a clip added there fills every shot in the group on that channel (one file, as the b-roll bin
-- ticks it). Only shots filmed the same way are grouped: structured videos' shots with each other, a
-- text video format's shots with other text shots, stills only with stills, and never a library shot
-- (nobody films it).

alter table public.broll_shots add column film_group uuid;
comment on column public.broll_shots.film_group is 'Shots with the same film_group on a shoot are filmed together: one card on the checklist, one clip for all of them. Null: filmed on its own.';
create index broll_shots_film_group_idx on public.broll_shots (shoot_id, film_group) where film_group is not null;

create function private.broll_film_group() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.film_group is null then
    return new;
  end if;
  if new.from_library then
    raise exception 'A library shot isn''t filmed, so it can''t be filmed with other shots';
  end if;
  if exists (
    select 1 from public.broll_shots other
    where other.shoot_id = new.shoot_id and other.film_group = new.film_group and other.id <> new.id
      and ((other.text_format_id is null) <> (new.text_format_id is null) or other.still <> new.still or other.from_library)
  ) then
    raise exception 'Shots filmed together have to be the same kind: structured videos'' shots together, text videos'' shots together, stills only with stills';
  end if;
  return new;
end $$;

create trigger broll_film_group before insert or update of film_group, text_format_id, still, from_library on public.broll_shots
  for each row execute function private.broll_film_group();
