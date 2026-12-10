-- Kanvas contract version 2 (docs/contract-kanvas.md §3a, 2026-12-09): template formats. A static
-- format can be one of Kanvas's built-in iPhone screens, drawn by code and filled with the copy (no
-- image model, no example ad). Picking a template fixes the format's slots, variants and sizes to the
-- template's (shared/utils/statics.ts STATIC_TEMPLATES); a slot can be a text conversation (kind
-- "thread", in the slots jsonb).

alter table public.static_formats add column template text;
alter table public.static_formats drop constraint static_formats_text_render_check,
  add constraint static_formats_text_render_check check (text_render in ('ai', 'overlay', 'template')),
  add constraint static_formats_template_check check (
    template is null or template in ('ios-notes', 'ios-airdrop', 'ios-messages')),
  add constraint static_formats_template_render_check check ((text_render = 'template') = (template is not null));
comment on column public.static_formats.text_render is 'ai: the image model writes the copy; overlay: Kanvas sets it in type over the image; template: one of Kanvas''s built-in screens (template).';
comment on column public.static_formats.template is 'The Kanvas template (ios-notes, ios-airdrop, ios-messages) when text_render is template; null otherwise.';
comment on column public.static_formats.slots is '[{key, label, max_words, guidance, example, required, kind?}], in order; keys are lowercase snake case, unique in the format; kind text (default) or thread (a text conversation, one message per line starting them: or me:).';
