-- Text videos, part 2 (Joe, 2026-12-04; docs/contract.md §7b): text videos on a shoot. A shoot takes
-- text formats and texts from the Library (or Library hooks used as text), frozen once it's planned.
-- A text format's shots are b-roll shots, filmed per channel like any b-roll: adding the format makes
-- one shot per format shot, in order, and taking it off takes them with it. A text shot can be the
-- same as a format's b-roll shot (same_as), so one clip fills both; a still is a photo and is only
-- ever linked to other stills.

-- 1. Text formats on a shoot, with their shots as they were when added (the Library can change)
create table public.shoot_text_formats (
  org_id uuid not null default private.current_org_id() references public.orgs(id) on delete cascade,
  shoot_id uuid not null,
  text_format_id uuid not null,
  shots jsonb not null,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  primary key (shoot_id, text_format_id),
  constraint shoot_text_formats_shots_check check (jsonb_typeof(shots) = 'array' and jsonb_array_length(shots) between 1 and 20),
  foreign key (org_id, shoot_id) references public.shoots(org_id, id) on delete cascade,
  foreign key (org_id, text_format_id) references public.text_formats(org_id, id) on delete restrict
);
create index shoot_text_formats_format_idx on public.shoot_text_formats (text_format_id);
comment on table public.shoot_text_formats is 'Text video formats on a shoot (docs/contract.md §7b); shots is the format''s shots when it was added.';

alter table public.shoot_text_formats enable row level security;
create policy "org members can read" on public.shoot_text_formats for select to authenticated
  using (org_id = (select private.current_org_id()) and ((select not private.is_guest()) or private.guest_sees_shoot(shoot_id)));
create policy "the team can add to draft shoots" on public.shoot_text_formats for insert to authenticated
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())) and private.shoot_is_draft(shoot_id));
create policy "the team can delete from draft shoots" on public.shoot_text_formats for delete to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())) and private.shoot_is_draft(shoot_id));
grant select, insert, delete on public.shoot_text_formats to authenticated;

-- 2. Text on a shoot: a Library text or a Library hook used as text (scored as that hook), with its
--    code and lines as they were when added
create table public.shoot_texts (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default private.current_org_id() references public.orgs(id) on delete cascade,
  shoot_id uuid not null,
  text_template_id uuid,
  hook_template_id uuid,
  code text not null,
  lines jsonb not null,
  cast_channel_id uuid,
  sort_order integer not null default 0,
  created_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint shoot_texts_source_check check ((text_template_id is null) <> (hook_template_id is null)),
  constraint shoot_texts_lines_check check (jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 20),
  constraint shoot_texts_text_key unique (shoot_id, text_template_id),
  constraint shoot_texts_hook_key unique (shoot_id, hook_template_id),
  foreign key (org_id, shoot_id) references public.shoots(org_id, id) on delete cascade,
  foreign key (org_id, text_template_id) references public.text_templates(org_id, id) on delete restrict,
  foreign key (org_id, hook_template_id) references public.hook_templates(org_id, id) on delete restrict,
  foreign key (org_id, cast_channel_id) references public.channels(org_id, id) on delete set null (cast_channel_id)
);
create index shoot_texts_shoot_idx on public.shoot_texts (shoot_id);
comment on table public.shoot_texts is 'Text on a shoot for its text videos: a Library text or a Library hook used as text (docs/contract.md §7b).';
comment on column public.shoot_texts.code is 'T## for a text, H## for a hook: a hook used as text is scored as that hook.';
comment on column public.shoot_texts.cast_channel_id is 'Only for this channel''s videos; null = every channel.';

create or replace function private.guard_shoot_text() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.shoots s where s.id = coalesce(new.shoot_id, old.shoot_id) and s.status <> 'draft') then
    raise exception 'The shoot is planned: its text is frozen';
  end if;
  return coalesce(new, old);
end $$;
create trigger guard_shoot_text before insert or update or delete on public.shoot_texts
  for each row execute function private.guard_shoot_text();
create trigger stamp_creator before insert or update on public.shoot_texts
  for each row execute function private.stamp_creator();

alter table public.shoot_texts enable row level security;
create policy "org members can read" on public.shoot_texts for select to authenticated
  using (org_id = (select private.current_org_id()) and ((select not private.is_guest()) or private.guest_sees_shoot(shoot_id)));
create policy "the team can insert" on public.shoot_texts for insert to authenticated
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
create policy "the team can update" on public.shoot_texts for update to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())))
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
create policy "the team can delete" on public.shoot_texts for delete to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
grant select, insert, update, delete on public.shoot_texts to authenticated;

-- 3. A text format's shots are b-roll shots: one per format shot, in order (position from 1)
alter table public.broll_shots
  add column text_format_id uuid,
  add column position integer,
  add column still boolean not null default false,
  add constraint broll_shots_text_format_fkey foreign key (shoot_id, text_format_id)
    references public.shoot_text_formats (shoot_id, text_format_id) on delete cascade,
  add constraint broll_shots_text_check check (
    text_format_id is null
    or (format_id is null and feature_id is null and position is not null and position >= 1)),
  add constraint broll_shots_still_check check (not still or text_format_id is not null);
create index broll_shots_text_format_idx on public.broll_shots (shoot_id, text_format_id) where text_format_id is not null;
comment on column public.broll_shots.text_format_id is 'A text video format''s shot (docs/contract.md §7b): filmed per channel like b-roll, never under a VO.';
comment on column public.broll_shots.position is 'A text format shot''s place in the format, from 1.';
comment on column public.broll_shots.still is 'A photo, not a clip (text format shots only): it never moves.';

-- a still is only ever the same shot as another still, a clip as another clip
create function private.broll_same_media() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.same_as is not null and exists (select 1 from public.broll_shots l where l.id = new.same_as and l.still <> new.still) then
    raise exception 'A still can only be the same shot as another still';
  end if;
  return new;
end $$;
create trigger broll_same_media before insert or update of same_as, still on public.broll_shots
  for each row execute function private.broll_same_media();
