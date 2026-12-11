-- No more linked b-roll (Joe, 2026-12-11): a b-roll shot is never "the same as" another (the
-- planner's Also for… and a text shot's Same as…). One clip that fits several shots, structured or
-- text, is ticked against each of them on the checklist (the b-roll bin), so nothing is filmed or
-- uploaded twice. Linked shots become their own shots: each keeps its description (the lead's, kept
-- in sync until now), beat, format and feature. A linked shot already filmed had its clips ticked
-- for every shot of the group on the checklist, so each keeps those clips.

drop trigger broll_same_as on public.broll_shots;
drop trigger broll_lead_changed on public.broll_shots;
drop trigger broll_lead_removed on public.broll_shots;
drop trigger broll_same_media on public.broll_shots;
drop function private.broll_same_as();
drop function private.broll_lead_changed();
drop function private.broll_lead_removed();
drop function private.broll_same_media();

drop index public.broll_shots_same_as_idx;
alter table public.broll_shots drop column same_as;
