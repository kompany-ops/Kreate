-- Text videos, simplified (Joe, 2026-12-09): everything about a text video lives in its format. A
-- text video format holds its shots, the text suggested for it and the songs that suit it, and the
-- Library has one Formats tab for text videos. On a shoot, each format's text is picked from its
-- suggestions (or written there, which adds a suggestion), and a text plays only over its own
-- format. Library hooks can no longer be used as text.
--
-- Shoots already planned keep what they had: their text has no format and still plays over every
-- format on the shoot, so their recipes, batches and scores don't change.

-- 1. A Library text belongs to one format: the one it was used with most on shoots, and a copy (the
--    next T## code) goes into each other format it was used with. Text never used with a format
--    stays without one until someone moves it into a format in the Library (or archives it).
alter table public.text_templates add column text_format_id uuid,
  add constraint text_templates_text_format_fkey foreign key (org_id, text_format_id)
    references public.text_formats (org_id, id) on delete restrict;
create index text_templates_text_format_idx on public.text_templates (text_format_id);
comment on column public.text_templates.text_format_id is 'The text video format it''s suggested for: it plays only over that format. Null: text from before formats held their text, waiting to be moved into one.';

do $$
declare
  t record;
  f record;
  first boolean;
  next_code text;
begin
  for t in select * from public.text_templates loop
    first := true;
    for f in
      select stf.text_format_id, count(*) as uses, min(tf.code) as code
      from public.shoot_texts st
      join public.shoot_text_formats stf on stf.shoot_id = st.shoot_id
      join public.text_formats tf on tf.id = stf.text_format_id
      where st.text_template_id = t.id
      group by stf.text_format_id
      order by count(*) desc, min(tf.code)
    loop
      if first then
        update public.text_templates set text_format_id = f.text_format_id where id = t.id;
        first := false;
      else
        select 'T' || lpad((coalesce(max(substring(code from 2)::int), 0) + 1)::text, 2, '0') into next_code
          from public.text_templates where org_id = t.org_id;
        insert into public.text_templates (org_id, code, lines, brand_id, tags, notes, source_url, archived, text_format_id, created_by)
          values (t.org_id, next_code, t.lines, t.brand_id, t.tags, t.notes, t.source_url, t.archived, f.text_format_id, t.created_by);
      end if;
    end loop;
  end loop;
end $$;

-- 2. Text on a shoot belongs to one of the shoot's formats (taking the format off takes its text).
--    Null only on text from before: it plays over every format on the shoot.
alter table public.shoot_texts add column text_format_id uuid,
  add constraint shoot_texts_text_format_fkey foreign key (shoot_id, text_format_id)
    references public.shoot_text_formats (shoot_id, text_format_id) on delete cascade;
create index shoot_texts_text_format_idx on public.shoot_texts (shoot_id, text_format_id);
comment on column public.shoot_texts.text_format_id is 'The shoot''s text video format it plays over. Null: text from before, which plays over every format on the shoot.';

-- draft shoots: each Library text goes under its format when that's on the shoot, or under the
-- shoot's only format. Planned shoots are frozen and keep theirs as it was.
update public.shoot_texts st set text_format_id = coalesce(
  (select stf.text_format_id from public.shoot_text_formats stf
     join public.text_templates tt on tt.id = st.text_template_id and tt.text_format_id = stf.text_format_id
   where stf.shoot_id = st.shoot_id),
  (select min(stf.text_format_id::text)::uuid from public.shoot_text_formats stf where stf.shoot_id = st.shoot_id
   having count(*) = 1))
from public.shoots s
where s.id = st.shoot_id and s.status = 'draft' and st.text_template_id is not null;

-- 3. No new hooks as text (the ones already on shoots stay)
alter table public.shoot_texts add constraint shoot_texts_no_hooks check (hook_template_id is null) not valid;

-- 4. A format on a shoot can leave out some of its songs
alter table public.shoot_text_formats add column skipped_track_ids uuid[] not null default '{}';
comment on column public.shoot_text_formats.skipped_track_ids is 'The format''s songs this shoot doesn''t use.';
create policy "the team can update draft shoots" on public.shoot_text_formats for update to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())) and private.shoot_is_draft(shoot_id))
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())) and private.shoot_is_draft(shoot_id));
grant update (skipped_track_ids) on public.shoot_text_formats to authenticated;
