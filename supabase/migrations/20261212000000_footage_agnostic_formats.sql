-- Formats are footage-agnostic (Joe, 2026-11-30): a format says what's said in each beat, not how
-- its footage is used. Every VO beat is filmed on camera (or is a message on screen, or a voice
-- note); the untreated version is face to camera, and treatments decide the rest: Over b-roll (back,
-- on the VO only), greenscreen and picture-in-picture. Hooks and CTAs always play their own take,
-- a standalone format's own too, so a CTA is always said on camera (the VO mode goes).
-- Live shoots keep their manifests, so their recipes don't change.

-- 1. formats: a beat over b-roll is a filmed beat (face); on screen and voice notes stay
update public.formats f
set beat_display = (
  select coalesce(jsonb_object_agg(key, case when value = '"broll"'::jsonb then '"face"'::jsonb else value end), '{}'::jsonb)
  from jsonb_each(f.beat_display)
)
where exists (select 1 from jsonb_each(f.beat_display) where value = '"broll"'::jsonb);

alter table public.formats add constraint formats_footage_agnostic
  check (not (beat_display @? '$.* ? (@ == "broll")'));
comment on column public.formats.beat_display is 'beat -> "face" (filmed: the shoot''s treatments decide how it''s shown), "screen" (a message, not filmed) or "voice_note". Missing = face. Never "broll": formats are footage-agnostic (2026-11-30).';

-- 2. CTAs are always said on camera
update public.cta_templates set mode = 'sync' where mode = 'vo';
alter table public.cta_templates drop constraint cta_templates_mode_check;
alter table public.cta_templates add constraint cta_templates_mode_check check (mode = 'sync');

update public.formats set cta_modes = array['sync'] where cta_modes <> array['sync'];
alter table public.formats drop constraint formats_cta_modes_check;
alter table public.formats add constraint formats_cta_modes_check check (cta_modes <@ array['sync']);

-- shoots not yet in editing (the footage is on camera either way); Live and editing ones keep theirs
update public.shoot_items i
set cta_mode = 'sync'
from public.shoots s
where s.id = i.shoot_id and i.kind = 'cta' and i.cta_mode = 'vo' and s.status not in ('editing', 'edited');
comment on column public.shoot_items.cta_mode is 'A CTA''s mode: always sync (said on camera) from 2026-11-30; vo (over b-roll) only on shoots that went to editing before then.';

-- 3. treatments: Over b-roll is back, on the VO only (it needs b-roll filmed); Face to camera goes,
-- since the untreated version is face to camera now
alter table public.treatments disable trigger treatments_protect_system;

insert into public.treatments (name, description, kind, placement, needs, component, settings, active, system, sort_order)
values ('Over b-roll', 'The VO over b-roll: every VO beat plays the speaker''s voice over the channel''s b-roll (the hook and CTA stay on camera). Needs b-roll filmed.', 'layout', 'vo', '{}', 'layout', '{"show": "broll"}', true, true, 2);

update public.treatments set archived = true, active = false
where system and component = 'layout' and settings ->> 'show' = 'face';

alter table public.treatments enable trigger treatments_protect_system;
