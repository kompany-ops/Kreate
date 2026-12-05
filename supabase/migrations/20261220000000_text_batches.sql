-- Text videos, part 3 (Joe, 2026-12-04; docs/contract.md §7b): text batches (TB01…), batched apart
-- from talking videos (B##) and statics (SB##) so their scores never mix. Undo and reset already
-- work per medium. A text recipe is scored on its text (or, for a hook used as text, that hook: the
-- same element as the talking hook), its format and its song.

alter table public.shoot_shortlists drop constraint shoot_shortlists_medium_check,
  add constraint shoot_shortlists_medium_check check (medium in ('video', 'static', 'text'));
alter table public.shoot_shortlists drop constraint shoot_shortlists_code_check,
  add constraint shoot_shortlists_code_check check (
    (medium = 'video' and code ~ '^B[0-9]{2,}$')
    or (medium = 'static' and code ~ '^SB[0-9]{2,}$')
    or (medium = 'text' and code ~ '^TB[0-9]{2,}$'));
comment on column public.shoot_shortlists.medium is 'video (B##, recipes.json), static (SB##, statics.json) or text (TB##, text recipes in recipes.json), each its own loop.';

alter table public.batch_scores drop constraint batch_scores_element_kind_check,
  add constraint batch_scores_element_kind_check check (element_kind in (
    'hook', 'vo', 'cta', 'format', 'hook_type', 'treatment', 'person', 'static_format', 'variant', 'static_copy', 'avatar',
    'text', 'text_format', 'track'));
alter table public.shoot_element_overrides drop constraint shoot_element_overrides_element_kind_check,
  add constraint shoot_element_overrides_element_kind_check check (element_kind in (
    'hook', 'vo', 'cta', 'format', 'hook_type', 'treatment', 'person', 'static_format', 'variant', 'static_copy', 'avatar',
    'text', 'text_format', 'track'));

comment on function public.undo_batch(uuid, text) is 'Deletes the shoot''s latest batch of a medium (video, static or text) and its scores; returns its code.';
comment on function public.reset_batches(uuid, text) is 'Deletes every batch of a medium (video, static or text) on the shoot and their scores; returns their codes.';
