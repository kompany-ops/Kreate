-- The Kanvas catalogue (docs/contract-kanvas.md §9, Joe 2026-12-11): organisations use only the
-- static formats Kanvas has tested (docs/kanvas-catalogue.json), turning them on; nobody makes their
-- own. A static format in use is a catalogue format (catalogue_id), whose definition Kreate always
-- reads from the catalogue.
--
-- Formats from before: one made as a Kanvas template is that template's catalogue format, and one
-- named like a tested AI format (Sale banner, Us vs them) is that one: the first of each per
-- organisation (by code) is linked. Every other format is archived as untested: shoots that have it
-- keep it, and new shoots can't add it.

alter table public.static_formats add column catalogue_id text;
comment on column public.static_formats.catalogue_id is 'The Kanvas catalogue format this is (docs/kanvas-catalogue.json); its definition is read from the catalogue. Null: from before the catalogue, untested and archived.';

with candidates as (
  select id, org_id, code,
    case
      when template = 'ios-notes' then 'notes-app'
      when template = 'ios-airdrop' then 'airdrop'
      when template = 'ios-messages' then 'text-thread'
      when lower(trim(name)) = 'sale banner' then 'sale-banner'
      when lower(trim(name)) in ('us vs them', 'us vs. them', 'us vs them comparison') then 'us-vs-them'
    end as catalogue_id
  from public.static_formats
), firsts as (
  select distinct on (org_id, catalogue_id) id, catalogue_id
  from candidates
  where catalogue_id is not null
  order by org_id, catalogue_id, code
)
update public.static_formats f set catalogue_id = firsts.catalogue_id
from firsts where f.id = firsts.id;

update public.static_formats set archived = true where catalogue_id is null and not archived;

-- A linked AI format's example ads were the organisation's own uploads (possibly someone else's real
-- ad): its reference is only ever the catalogue's example ad. They're dropped, and the format starts
-- off: turning it on again in Library → Statics stores the catalogue's example (shoots that have it
-- keep it meanwhile). Templates take no example ad.
update public.static_formats set reference_images = '[]'::jsonb, archived = true
where catalogue_id in ('sale-banner', 'us-vs-them');

create unique index static_formats_catalogue_idx on public.static_formats (org_id, catalogue_id) where catalogue_id is not null;
-- only a catalogue format can be in use
alter table public.static_formats add constraint static_formats_catalogue_check check (archived or catalogue_id is not null);
