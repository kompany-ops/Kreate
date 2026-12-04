-- A new format saves with only what the Library form and the AI connector's add_format send: every
-- column they leave out has a default its checks accept (2026-12-04: cta_modes defaulted to
-- {sync,vo} after its check narrowed to {sync}, so no format could be added).
-- Raises on the first failure, and rolls everything back either way.

begin;

do $$
declare
  me uuid := gen_random_uuid();
  mine uuid;
begin
  insert into auth.users (id, email, aud, role) values (me, 'new-formats@example.com', 'authenticated', 'authenticated');
  perform set_config('role', 'authenticated', true);
  perform set_config('request.jwt.claims', json_build_object('sub', me, 'role', 'authenticated')::text, true);
  mine := public.create_org('New Formats', 'new-formats');

  -- as the Library form sends it (org_id from the request)
  insert into public.formats (code, name, description, kind, beats, beat_descriptions, beat_examples, beat_display, beat_broll, target_seconds, source_url)
  values ('FX1', 'Modular', null, 'modular', array['problem', 'product'], '{}', '{}', '{"problem": "face", "product": "face"}', '{}', null, null);
  -- as add_format sends a standalone one
  insert into public.formats (code, name, description, kind, beats, beat_descriptions, beat_examples, beat_display, beat_broll, target_seconds, source_url, brand_id)
  values ('FX2', 'Standalone', 'x', 'standalone', array['hook', 'problem', 'cta'], '{"problem": "Say it"}', '{}', '{"hook": "face", "problem": "screen", "cta": "face"}', '{}', 30, null, null);

  perform set_config('role', 'postgres', true);
  if (select count(*) from public.formats where org_id = mine and code in ('FX1', 'FX2') and cta_modes = array['sync']) <> 2 then
    raise exception 'FAILED: new formats didn''t save with cta_modes {sync}';
  end if;
end $$;

select 'new formats: all checks passed' as result;
rollback;
