-- No b-roll variations (Joe, 2026-12-16): they asked each channel for several clips of every b-roll
-- shot and made several b-roll selections per hook + VO + CTA, which added little variety and had
-- people adding one clip several times (S009). Every shot now wants one clip per channel and every
-- hook + VO + CTA gets one selection. The manifest's plan still says broll_variations: 1 for Klip.

alter table public.shoots drop column broll_variations;
