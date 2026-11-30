-- New shoots film one clip per b-roll shot per channel, and make one b-roll selection per hook +
-- VO + CTA (Joe, 2026-11-30). Existing shoots keep what they have; it can still be raised in Setup.
alter table public.shoots alter column broll_variations set default 1;
comment on column public.shoots.broll_variations is 'B-roll selections per hook + VO + CTA (each its own recipe), and the clips each channel films of every b-roll shot. Default 1.';
