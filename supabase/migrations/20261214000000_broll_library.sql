-- B-roll libraries (Joe, 2026-11-30): b-roll outlives the shoot that filmed it. When a shoot goes
-- Live, its edited b-roll is copied (in Dropbox) into its product's library,
-- `<brand>/<product>/b-roll/{raw,edited}/<channel>/<shoot>_<file>`, or into the general library,
-- `_b-roll/…`, when no product is visible in it. Later shoots pick clips from them (planning from
-- the libraries comes next). A library clip is archived, never deleted: recipes written earlier
-- may still play it.

-- 1. a b-roll shot says whether the product is in it (no: its clips go to the general library)
alter table public.broll_shots add column product_visible boolean not null default true;
comment on column public.broll_shots.product_visible is 'Is the product in the shot? No: its clips go to the general b-roll library when the shoot goes Live, usable for any product.';

-- 2. the libraries
create table public.broll_library (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null default private.current_org_id() references public.orgs (id) on delete cascade,
  -- the product library it's in; null: the general library (no product visible)
  product_id uuid,
  -- the channel that filmed it, and whether any channel can use it (hands only, a neutral pack shot)
  channel_id uuid,
  any_channel boolean not null default false,
  -- relative to the Kreate Dropbox folder, in Dropbox's case
  edited_path text not null,
  raw_path text,
  description text not null default '',
  -- the beats it was filmed for ("general" for product shots), and the features it shows (none: generic)
  sections text[] not null default '{}',
  feature_ids uuid[] not null default '{}',
  product_visible boolean not null default true,
  duration numeric check (duration is null or duration >= 0),
  -- Dropbox's content hash, to spot the same file added again
  content_hash text,
  -- what Klip edited it with (opaque; Klip decides when it's stale)
  edit_version text,
  source_shoot_id uuid,
  source_shot_id uuid,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid default auth.uid(),
  constraint broll_library_path_key unique (org_id, edited_path),
  foreign key (org_id, product_id) references public.products (org_id, id) on delete cascade,
  foreign key (org_id, channel_id) references public.channels (org_id, id) on delete set null (channel_id),
  foreign key (org_id, source_shoot_id) references public.shoots (org_id, id) on delete set null (source_shoot_id)
);
create index broll_library_product_idx on public.broll_library (org_id, product_id);
create index broll_library_source_idx on public.broll_library (source_shoot_id);
create index broll_library_hash_idx on public.broll_library (org_id, content_hash) where content_hash is not null;
comment on table public.broll_library is 'B-roll that outlives its shoot: a product''s library (product_id) or the general one (null). Filled when a shoot goes Live; archived, never deleted.';

create trigger set_updated_at before update on public.broll_library
  for each row execute function private.set_updated_at();
create trigger stamp_creator before insert or update on public.broll_library
  for each row execute function private.stamp_creator();

alter table public.broll_library enable row level security;
create policy "org members can read" on public.broll_library for select to authenticated
  using (org_id = (select private.current_org_id()) and (select not private.is_guest()));
create policy "the team can insert" on public.broll_library for insert to authenticated
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
create policy "the team can update" on public.broll_library for update to authenticated
  using (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())))
  with check (org_id = (select private.current_org_id()) and (select private.is_org_admin(private.current_org_id())));
-- no delete: archive instead (recipes written earlier may still play a clip)
grant select, insert, update on public.broll_library to authenticated;
