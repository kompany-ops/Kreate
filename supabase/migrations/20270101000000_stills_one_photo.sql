-- Stills are one photo each (Joe, 2026-12-12; Kanvas contract v3): a product still is the shoot's,
-- taken once by anyone (raw/stills/product/), and an avatar still is each channel's
-- (raw/<channel>/stills/avatar/). How many photos a still wants goes: it's always one.

alter table public.still_shots drop column count;
