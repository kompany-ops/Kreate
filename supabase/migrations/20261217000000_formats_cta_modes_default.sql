-- Fix (2026-12-04): 20261212000000_footage_agnostic_formats narrowed formats_cta_modes_check to
-- {sync} but left the column default at {sync,vo}, so every new format (Library form and the AI
-- connector's add_format, neither of which sets cta_modes) broke the check.

alter table public.formats alter column cta_modes set default array['sync'];
