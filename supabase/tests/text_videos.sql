-- Text videos, Library (20261218000000_text_videos_library.sql): text, text formats and music save
-- with what the Library sends, their checks refuse bad lines, shots and tracks without licence proof,
-- another organisation can't see them, and Library rows can't be deleted.
-- Raises on the first failure, and rolls everything back either way.

begin;

do $$
declare
  me uuid := gen_random_uuid();
  other uuid := gen_random_uuid();
  mine uuid;
  f uuid;
  t uuid;
  n integer;
begin
  insert into auth.users (id, email, aud, role) values
    (me, 'text-videos@example.com', 'authenticated', 'authenticated'),
    (other, 'text-videos-other@example.com', 'authenticated', 'authenticated');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', me, 'role', 'authenticated')::text, true);
  mine := public.create_org('Text Videos', 'text-videos');

  insert into public.text_templates (code, lines) values ('T01', '[{"text":"Stop scrolling","role":"hook","emphasis":["Stop"]},{"text":"Try this","hold":2}]');
  begin insert into public.text_templates (code, lines) values ('T02', '[{"text":"  "}]'); raise exception 'FAILED: a blank line saved'; exception when check_violation then null; end;
  begin insert into public.text_templates (code, lines) values ('T03', '[{"text":"x","role":"vo"}]'); raise exception 'FAILED: an unknown role saved'; exception when check_violation then null; end;
  begin insert into public.text_templates (code, lines) values ('T04', '[]'); raise exception 'FAILED: a text with no lines saved'; exception when check_violation then null; end;
  begin insert into public.text_templates (code, lines) values ('X1', '[{"text":"x"}]'); raise exception 'FAILED: a bad code saved'; exception when check_violation then null; end;

  insert into public.text_formats (code, name, shots) values ('TF01', 'Pan', '[{"description":"slow pan","kind":"clip","seconds":4},{"description":"hero","kind":"still"}]') returning id into f;
  begin insert into public.text_formats (code, name, shots) values ('TF02', 'x', '[{"description":"a","kind":"gif"}]'); raise exception 'FAILED: an unknown shot kind saved'; exception when check_violation then null; end;
  begin insert into public.text_formats (code, name, shots) values ('TF03', 'x', '[{"description":"a","kind":"clip","seconds":0}]'); raise exception 'FAILED: zero seconds saved'; exception when check_violation then null; end;
  begin insert into public.text_formats (code, name, shots) values ('TF04', 'x', '[]'); raise exception 'FAILED: a format with no shots saved'; exception when check_violation then null; end;

  begin insert into public.music_tracks (title, path, duration, licence) values ('a', '_music/a.mp3', 30, 'licensed'); raise exception 'FAILED: a track saved without licence proof'; exception when check_violation then null; end;
  insert into public.music_tracks (title, path, duration, licence, licence_url) values ('a', '_music/a.mp3', 30, 'cc0', 'https://creativecommons.org/publicdomain/zero/1.0/') returning id into t;
  insert into public.music_tracks (title, path, duration, licence, licence_proof_path) values ('b', '_music/b.mp3', 40, 'licensed', '_music/_licences/b.pdf');
  insert into public.text_format_tracks (text_format_id, track_id) values (f, t);

  -- Library rows are archived, never deleted
  delete from public.text_templates;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAILED: text was deleted'; end if;
  delete from public.music_tracks;
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'FAILED: a track was deleted'; end if;

  -- another organisation sees none of it
  perform set_config('request.jwt.claims', json_build_object('sub', other, 'role', 'authenticated')::text, true);
  perform public.create_org('Other Text Videos', 'other-text-videos');
  if exists (select 1 from public.text_templates) or exists (select 1 from public.text_formats)
    or exists (select 1 from public.music_tracks) or exists (select 1 from public.text_format_tracks) then
    raise exception 'FAILED: another organisation can see text videos';
  end if;
end $$;

select 'text videos: all checks passed' as result;
rollback;
