-- No general product shots (Joe, 2026-12-02): b-roll is only ever a format beat's, so product
-- shots never fill gaps in a problem beat. Shoots that haven't gone to editing lose their general
-- shots (no format), with the records of any clips uploaded for them (the files stay in Dropbox);
-- shoots in editing or Live keep theirs, since their manifests and recipes already use them.
-- Kreate no longer adds them (planner and AI connector), and recipes from manifest 18 don't top
-- beats up with product shots.

delete from public.shoot_clips c
using public.broll_shots b, public.shoots s
where b.format_id is null
  and s.id = b.shoot_id
  and s.status in ('draft', 'planned', 'shooting', 'filmed')
  and c.shoot_id = b.shoot_id
  and c.target like 'broll:' || b.id::text || ':%';

delete from public.broll_shots b
using public.shoots s
where b.format_id is null
  and s.id = b.shoot_id
  and s.status in ('draft', 'planned', 'shooting', 'filmed');

comment on column public.settings.general_broll is 'Unused since 2026-12-02 (no general product shots: b-roll is only a format beat''s). Kept as saved.';
