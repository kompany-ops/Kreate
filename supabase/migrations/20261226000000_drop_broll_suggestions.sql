-- No more b-roll suggestions (Joe, 2026-12-11): they weren't useful for structured videos. A
-- format's beats no longer carry suggested shots (formats.beat_broll), and Settings → Defaults no
-- longer has general product shots (settings.general_broll). B-roll shots are written on the shoot.

-- the partnership sync copies a format's beat_broll: take it out of the function first
do $$
declare
  def text := pg_get_functiondef('private.sync_partnership'::regproc);
begin
  def := replace(def, 'beat_descriptions, beat_broll, kind', 'beat_descriptions, kind');
  def := replace(def, 'f.beat_descriptions, f.beat_broll, f.kind', 'f.beat_descriptions, f.kind');
  def := replace(def, 'beat_broll = excluded.beat_broll, ', '');
  if def like '%beat_broll%' then
    raise exception 'private.sync_partnership still mentions beat_broll';
  end if;
  execute def;
end $$;

alter table public.formats drop column beat_broll;
alter table public.settings drop column general_broll;
