-- Text videos, phase 4: the AI connector adds text (T##) and text video formats (TF##) to the Library
-- tagged ai-draft, like hooks, CTAs and static formats, and the organisation's chat gets a note.
create or replace function public.post_ai_drafts_event(p_kind text, p_count integer)
returns void
language plpgsql security definer set search_path = '' as $$
declare
  org uuid := private.current_org_id();
  app text := coalesce((select c.client_name from auth.oauth_clients c where c.id::text = (select auth.jwt() ->> 'client_id')), 'An AI app');
  who text;
begin
  if org is null or p_count < 1 or p_kind not in ('hooks', 'CTAs', 'static formats', 'texts', 'text video formats') then return; end if;
  select coalesce(m.display_name, p.display_name, p.full_name, p.email) into who
  from public.org_members m join public.profiles p on p.id = m.user_id
  where m.org_id = org and m.user_id = (select auth.uid());
  perform private.post_org_event(org, 'ai_drafts',
    concat(app, ' added ', p_count, ' ', case when p_count = 1 then rtrim(p_kind, 's') else p_kind end, ' for ', coalesce(who, 'someone'), ' to review.'),
    jsonb_build_object('kind', p_kind, 'count', p_count, 'app', app));
end $$;
