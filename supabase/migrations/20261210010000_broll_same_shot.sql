-- The b-roll bin, part 2: one b-roll shot used for several beats, formats or features. A shot
-- can be the same as another (its lead): it has the lead's description (kept in sync, never its
-- own), is filmed once with it on the checklist (one clip ticks every shot of the group on that
-- channel), and keeps its own beat, format, feature and channel, so its folder and the VOs it goes
-- under are as for any shot. Removing the lead makes the next shot in the group the lead.
alter table public.broll_shots add column same_as uuid references public.broll_shots (id) on delete set null;
create index broll_shots_same_as_idx on public.broll_shots (same_as) where same_as is not null;
comment on column public.broll_shots.same_as is 'The lead shot this one is the same as (one description, filmed once, used for this beat too); null = its own shot.';

-- a follower points at a lead on the same shoot (never at another follower) and has its description
create function private.broll_same_as() returns trigger
language plpgsql set search_path = '' as $$
declare
  lead public.broll_shots;
begin
  if new.same_as is null then
    return new;
  end if;
  select * into lead from public.broll_shots where id = new.same_as;
  if lead.id is not null and lead.same_as is not null then
    select * into lead from public.broll_shots where id = lead.same_as;
  end if;
  if lead.id is null or lead.shoot_id <> new.shoot_id or lead.id = new.id then
    raise exception 'A b-roll shot can only be the same as another shot on its shoot';
  end if;
  new.same_as := lead.id;
  new.description := lead.description;
  return new;
end $$;
create trigger broll_same_as before insert or update of same_as, description on public.broll_shots
  for each row execute function private.broll_same_as();

-- a lead's new description goes to its followers; a lead that becomes a follower brings its own along
create function private.broll_lead_changed() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.same_as is not null then
    update public.broll_shots set same_as = new.same_as where same_as = new.id;
  elsif new.description is distinct from old.description then
    update public.broll_shots set description = new.description where same_as = new.id;
  end if;
  return null;
end $$;
create trigger broll_lead_changed after update of same_as, description on public.broll_shots
  for each row when (pg_trigger_depth() < 2) execute function private.broll_lead_changed();

-- removing a lead: the next shot in its group leads the rest
create function private.broll_lead_removed() returns trigger
language plpgsql set search_path = '' as $$
declare
  heir uuid;
begin
  select id into heir from public.broll_shots where same_as = old.id order by sort_order, created_at limit 1;
  if heir is not null then
    update public.broll_shots set same_as = null where id = heir;
    update public.broll_shots set same_as = heir where same_as = old.id;
  end if;
  return old;
end $$;
create trigger broll_lead_removed before delete on public.broll_shots
  for each row execute function private.broll_lead_removed();
