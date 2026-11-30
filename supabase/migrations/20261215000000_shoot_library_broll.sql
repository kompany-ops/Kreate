-- B-roll libraries, step 2 (Joe, 2026-11-30): a shoot ticks library clips for its b-roll shots
-- instead of filming them again. A ticked clip fills the shot on the channel it was filmed on, or
-- on every channel the shot is filmed for when it's marked for any channel. Ticks are set until the
-- shoot goes to editing: Klip is given them with the plan (contract v6).
create table public.shoot_library_broll (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default private.current_org_id() references public.orgs (id) on delete cascade,
  shoot_id uuid not null,
  shot_id uuid not null references public.broll_shots (id) on delete cascade,
  library_clip_id uuid not null references public.broll_library (id) on delete restrict,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint shoot_library_broll_key unique (shot_id, library_clip_id),
  foreign key (org_id, shoot_id) references public.shoots (org_id, id) on delete cascade
);
create index shoot_library_broll_shoot_idx on public.shoot_library_broll (shoot_id);
create index shoot_library_broll_clip_idx on public.shoot_library_broll (library_clip_id);
comment on table public.shoot_library_broll is 'Library b-roll a shoot uses for a shot instead of filming it: the clip fills the shot on its own channel, or on every channel when it''s marked for any channel.';

-- the shot is on the shoot, and ticks change only before editing (Klip is given them with the plan)
create function private.guard_shoot_library_broll() returns trigger
language plpgsql set search_path = '' as $$
declare
  row public.shoot_library_broll := coalesce(new, old);
begin
  -- the shot (or the whole shoot) is being deleted: its ticks go with it
  if tg_op = 'DELETE' and not exists (select 1 from public.broll_shots b where b.id = row.shot_id) then
    return old;
  end if;
  if not exists (select 1 from public.broll_shots b where b.id = row.shot_id and b.shoot_id = row.shoot_id) then
    raise exception 'That b-roll shot isn''t on this shoot';
  end if;
  if exists (select 1 from public.shoots s where s.id = row.shoot_id and s.status in ('editing', 'edited')) then
    raise exception 'The shoot has gone to editing: its library b-roll is set';
  end if;
  return coalesce(new, old);
end $$;
create trigger guard_shoot_library_broll before insert or update or delete on public.shoot_library_broll
  for each row execute function private.guard_shoot_library_broll();
create trigger stamp_creator before insert or update on public.shoot_library_broll
  for each row execute function private.stamp_creator();

alter table public.shoot_library_broll enable row level security;
create policy "org members can read" on public.shoot_library_broll for select to authenticated
  using (org_id = (select private.current_org_id()) and ((select not private.is_guest()) or private.guest_sees_shoot(shoot_id)));
-- anyone filming can tick one: the checklist offers a library clip when a phone adds the same file
create policy "members can insert" on public.shoot_library_broll for insert to authenticated
  with check (org_id = (select private.current_org_id()) and (select not private.is_guest()));
create policy "the team can delete" on public.shoot_library_broll for delete to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
grant select, insert, delete on public.shoot_library_broll to authenticated;

-- the raw file's content hash too: phones upload raw clips, so that's what a new clip matches
alter table public.broll_library add column raw_content_hash text;
create index broll_library_raw_hash_idx on public.broll_library (org_id, raw_content_hash) where raw_content_hash is not null;
comment on column public.broll_library.raw_content_hash is 'Dropbox''s content hash of the raw file: a phone adding the same clip again is offered the library''s instead.';
