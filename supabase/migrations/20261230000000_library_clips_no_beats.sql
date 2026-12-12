-- Library clips have no beats (Joe, 2026-12-12): a shoot puts a clip under whatever beat it suits,
-- and later shoots find clips by their description. As with features (20261228000000), the column goes.

alter table public.broll_library drop column sections;
