-- Text videos on a shoot (20261219000000_text_video_shoots.sql): text formats and texts on a draft
-- shoot, a text format's shots as b-roll shots (never with a format or feature), stills linked only
-- to stills, and text frozen once the shoot is planned. Run against the live schema; rolls back.
begin;
do $$
declare
  s uuid; o uuid; tf uuid; tt uuid; clip uuid; still uuid; other uuid; planned uuid;
begin
  select id, org_id into s, o from public.shoots where status = 'draft' limit 1;
  if s is null then raise exception 'needs a draft shoot to test on'; end if;
  insert into public.text_formats (org_id, code, name, shots) values (o, 'TF99', 'Test', '[{"description":"pan","kind":"clip"},{"description":"hero","kind":"still"}]') returning id into tf;
  insert into public.text_templates (org_id, code, lines) values (o, 'T99', '[{"text":"Hello"}]') returning id into tt;
  insert into public.shoot_text_formats (org_id, shoot_id, text_format_id, shots) select o, s, tf, shots from public.text_formats where id = tf;
  insert into public.shoot_texts (org_id, shoot_id, text_template_id, code, lines) values (o, s, tt, 'T99', '[{"text":"Hello"}]');

  insert into public.broll_shots (org_id, shoot_id, beat, description, text_format_id, position, sort_order) values (o, s, 'text', 'pan', tf, 1, 990) returning id into clip;
  insert into public.broll_shots (org_id, shoot_id, beat, description, text_format_id, position, still, sort_order) values (o, s, 'text', 'hero', tf, 2, true, 991) returning id into still;

  begin
    insert into public.broll_shots (org_id, shoot_id, beat, description, sort_order, still) values (o, s, 'problem', 'x', 992, true);
    raise exception 'FAILED: a still outside a text format saved';
  exception when check_violation then null;
  end;
  begin
    insert into public.broll_shots (org_id, shoot_id, beat, description, text_format_id, sort_order) values (o, s, 'text', 'x', tf, 993);
    raise exception 'FAILED: a text shot without a position saved';
  exception when check_violation then null;
  end;
  begin
    insert into public.broll_shots (org_id, shoot_id, beat, description, sort_order, same_as) values (o, s, 'problem', 'x', 994, still);
    raise exception 'FAILED: a clip shot linked to a still';
  exception when raise_exception then
    if sqlerrm like 'FAILED%' then raise; end if;
  end;
  -- a structured clip shot and a text clip shot can be the same shot
  insert into public.broll_shots (org_id, shoot_id, beat, description, sort_order) values (o, s, 'problem', 'pan of the product', 995) returning id into other;
  update public.broll_shots set same_as = other where id = clip;
  if (select description from public.broll_shots where id = clip) <> 'pan of the product' then
    raise exception 'FAILED: a linked text shot didn''t take its lead''s description';
  end if;
  begin
    insert into public.shoot_texts (org_id, shoot_id, code, lines) values (o, s, 'T98', '[{"text":"x"}]');
    raise exception 'FAILED: a text with no source saved';
  exception when check_violation then null;
  end;

  -- text on a planned shoot is frozen
  select id into planned from public.shoots where org_id = o and status <> 'draft' limit 1;
  if planned is not null then
    begin
      insert into public.shoot_texts (org_id, shoot_id, text_template_id, code, lines) values (o, planned, tt, 'T99', '[{"text":"x"}]');
      raise exception 'FAILED: text added to a planned shoot';
    exception when raise_exception then
      if sqlerrm like 'FAILED%' then raise; end if;
    end;
  end if;
end $$;
select 'text video shoots: all checks passed' as result;
rollback;
