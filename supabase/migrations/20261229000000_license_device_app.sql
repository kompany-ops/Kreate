-- Kanvas connects the way Klip does (Joe, 2026-12-11): the same device codes and the same license
-- token, so each code remembers which app asked for it. Its activation page then names that app.
-- Codes Klip started before this (it sends no app) are Klip's.

alter table public.license_device_codes
  add column app text not null default 'klip' check (app in ('klip', 'kanvas'));
comment on column public.license_device_codes.app is 'The app that asked to connect: klip or kanvas. Names the app on the activation page; the token is the same for both.';
