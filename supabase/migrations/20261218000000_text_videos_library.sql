-- Text videos, part 1 (Joe, 2026-12-04; docs/contract.md §7b): the Library's text, text formats and
-- music. A text video is lines of on-screen text over an ordered list of shots, with music: no
-- talent, no voiceover. Text (the words) and a text format (the shots behind them, with the songs
-- that suit it) are separate and combined like hooks and VOs. Klip renders them.
-- Library rows are archived, never deleted (spec §13).

-- 1. Text: the words on screen, line by line
create table public.text_templates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default private.current_org_id() references public.orgs(id) on delete cascade,
  code text not null,
  lines jsonb not null,
  brand_id uuid,
  tags text[] not null default '{}',
  notes text,
  source_url text,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint text_templates_org_code_key unique (org_id, code),
  constraint text_templates_org_id_id_key unique (org_id, id),
  constraint text_templates_code_check check (code ~ '^T[0-9]{2,}$'),
  constraint text_templates_lines_check check (
    jsonb_typeof(lines) = 'array' and jsonb_array_length(lines) between 1 and 20
    and not jsonb_path_exists(lines, '$[*] ? (!(@.text.type() == "string") || @.text like_regex "^\\s*$")')
    and not jsonb_path_exists(lines, '$[*].role ? (@ != "hook" && @ != "body" && @ != "cta")')),
  foreign key (org_id, brand_id) references public.brands (org_id, id) on delete set null (brand_id)
);
create index text_templates_brand_id_idx on public.text_templates (brand_id);
comment on table public.text_templates is 'Text for text videos (Library → Text videos → Text): the words on screen, line by line. docs/contract.md §7b.';
comment on column public.text_templates.lines is '[{text, role?: hook|body|cta, emphasis?: string[], hold?: seconds}], in order; each a screen-sized line.';
comment on column public.text_templates.brand_id is 'Only for this brand''s shoots; null = any brand';

-- 2. Text formats: the shots behind the text, in order, and the songs that suit it
create table public.text_formats (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default private.current_org_id() references public.orgs(id) on delete cascade,
  code text not null,
  name text not null,
  description text,
  shots jsonb not null,
  brand_id uuid,
  tags text[] not null default '{}',
  source_url text,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint text_formats_org_code_key unique (org_id, code),
  constraint text_formats_org_id_id_key unique (org_id, id),
  constraint text_formats_code_check check (code ~ '^TF[0-9]{2,}$'),
  constraint text_formats_name_check check (length(trim(name)) > 0),
  constraint text_formats_shots_check check (
    jsonb_typeof(shots) = 'array' and jsonb_array_length(shots) between 1 and 20
    and not jsonb_path_exists(shots, '$[*] ? (!(@.description.type() == "string") || @.description like_regex "^\\s*$")')
    and not jsonb_path_exists(shots, '$[*].kind ? (@ != "clip" && @ != "still")')
    and not jsonb_path_exists(shots, '$[*].seconds ? (@.type() != "number" || @ <= 0 || @ > 60)')),
  foreign key (org_id, brand_id) references public.brands (org_id, id) on delete set null (brand_id)
);
create index text_formats_brand_id_idx on public.text_formats (brand_id);
comment on table public.text_formats is 'Text video formats (Library → Text videos → Formats): the shots behind the text, in order. docs/contract.md §7b.';
comment on column public.text_formats.shots is '[{description, kind: clip|still, seconds?}], in order; filmed per channel, like b-roll. A still never moves.';
comment on column public.text_formats.brand_id is 'Only for this brand''s shoots; null = any brand';

-- 3. Music: tracks in Dropbox (<UGC root>/_music/), each with licence proof
create table public.music_tracks (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default private.current_org_id() references public.orgs(id) on delete cascade,
  title text not null,
  artist text,
  path text not null,
  duration numeric not null,
  source text not null default 'upload',
  source_url text,
  licence text not null,
  licence_url text,
  licence_proof_path text,
  tags text[] not null default '{}',
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint music_tracks_org_id_id_key unique (org_id, id),
  constraint music_tracks_org_path_key unique (org_id, path),
  constraint music_tracks_title_check check (length(trim(title)) > 0),
  constraint music_tracks_duration_check check (duration > 0),
  constraint music_tracks_source_check check (source in ('upload', 'openverse')),
  constraint music_tracks_licence_check check (licence in ('cc0', 'pdm', 'licensed')),
  -- every track carries proof it may be used in paid ads
  constraint music_tracks_proof_check check (licence_url is not null or licence_proof_path is not null)
);
comment on table public.music_tracks is 'Music for text videos (Library → Text videos → Music). Every track must be cleared for paid ads with no attribution: cc0 / pdm (public domain, e.g. from Openverse) or licensed (with proof).';
comment on column public.music_tracks.path is 'Dropbox path relative to the UGC root (_music/<file>); recipes carry it absolute.';
comment on column public.music_tracks.licence_proof_path is 'Dropbox path (relative to the UGC root) of the licence proof: a receipt, licence PDF or screenshot.';

-- 4. A text format's song set
create table public.text_format_tracks (
  org_id uuid not null default private.current_org_id() references public.orgs(id) on delete cascade,
  text_format_id uuid not null,
  track_id uuid not null,
  sort_order integer not null default 0,
  primary key (text_format_id, track_id),
  foreign key (org_id, text_format_id) references public.text_formats (org_id, id) on delete cascade,
  foreign key (org_id, track_id) references public.music_tracks (org_id, id) on delete cascade
);
create index text_format_tracks_track_idx on public.text_format_tracks (track_id);
comment on table public.text_format_tracks is 'The songs that suit a text format; each recipe gets one, rotating through them.';

-- triggers, RLS: members (not guests) read; the team (admins) writes; no deletes on Library rows
do $$
declare
  t text;
begin
  foreach t in array array['text_templates', 'text_formats', 'music_tracks'] loop
    execute format('create trigger set_updated_at before update on public.%I for each row execute function private.set_updated_at()', t);
    execute format('create trigger stamp_creator before insert or update on public.%I for each row execute function private.stamp_creator()', t);
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "org members can read" on public.%I for select to authenticated using (org_id = (select private.current_org_id()) and (select not private.is_guest()))', t);
    execute format('create policy "the team can insert" on public.%I for insert to authenticated with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())))', t);
    execute format('create policy "the team can update" on public.%I for update to authenticated using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id()))) with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())))', t);
    execute format('grant select, insert, update on public.%I to authenticated', t);
  end loop;
end $$;
create trigger default_brand_scope before insert on public.text_templates for each row execute function private.default_brand_scope();
create trigger default_brand_scope before insert on public.text_formats for each row execute function private.default_brand_scope();

alter table public.text_format_tracks enable row level security;
create policy "org members can read" on public.text_format_tracks for select to authenticated
  using (org_id = (select private.current_org_id()) and (select not private.is_guest()));
create policy "the team can insert" on public.text_format_tracks for insert to authenticated
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
create policy "the team can delete" on public.text_format_tracks for delete to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
grant select, insert, delete on public.text_format_tracks to authenticated;
