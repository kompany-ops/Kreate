-- Treatments by section (Joe, 2026-11-27). Greenscreen and picture-in-picture are for the VO only,
-- never the hook or the CTA: a new placement, `vo` (every VO beat). Combinations are no longer set
-- up by hand: Kreate combines treatments that land on different sections of the video (one on the
-- hook, one on the VO, one on the CTA), so the curated combinations are archived. Shoots already
-- Live keep the treatments their manifest was given.
alter table public.treatments drop constraint if exists treatments_placement_check;
alter table public.treatments add constraint treatments_placement_check check (placement in ('hook', 'vo', 'video', 'cta'));
comment on column public.treatments.placement is 'Where it lands: hook, vo (every VO beat), cta, or video (the whole video). Treatments on different sections are combined automatically.';

update public.treatments set placement = 'vo' where component in ('greenscreen', 'picture_in_picture');

update public.treatments set archived = true, active = false where component = 'combo';
comment on column public.treatments.parts is 'Retired (2026-11-27): combinations are built automatically from treatments on different sections. Kept for the archived curated combinations older manifests name.';
