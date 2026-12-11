-- Library clips: several channels each, and no features.
-- A library clip can be for several channels (Joe, 2026-12-11): channel_ids lists the channels it
-- may be used on, and an empty list means every channel (what any_channel said). channel_id stays
-- the channel that filmed it, which names its folder in the library.

alter table public.broll_library add column channel_ids uuid[] not null default '{}';
comment on column public.broll_library.channel_ids is 'The channels this clip may be used on; empty means every channel. channel_id is the channel that filmed it.';

update public.broll_library
set channel_ids = case when any_channel or channel_id is null then '{}'::uuid[] else array[channel_id] end;

alter table public.broll_library drop column any_channel;

-- Library clips have no features (Joe, 2026-12-11): what a clip is about for a shoot is the library
-- shot's feature (the VOs it plays under), set on the shoot, never the clip's.
alter table public.broll_library drop column feature_ids;
