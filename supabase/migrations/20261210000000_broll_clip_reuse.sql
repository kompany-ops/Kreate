-- The b-roll bin: one b-roll clip (one file in Dropbox) can be ticked against several b-roll shots,
-- on any channel. Each tick is its own shoot_clips row (target broll:<shot>:<channel>:<n>) with the
-- same path; the app removes the file only with its last tick, and the manifest lists the file
-- under every channel and beat it's ticked for.
create index if not exists shoot_clips_shoot_path_idx on public.shoot_clips (shoot_id, path) where path is not null;
comment on column public.shoot_clips.path is 'Where it landed in Dropbox, once uploaded. B-roll rows can share a path: one file ticked for several shots (the file goes with the last of them).';
