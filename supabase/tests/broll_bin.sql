-- The b-roll bin: linked b-roll shots (same_as). Run against the live schema; rolls back.
begin;
do $$
declare
  s uuid; o uuid; l uuid; f uuid; g uuid; d text; sa uuid;
begin
  select id, org_id into s, o from public.shoots limit 1;
  insert into public.broll_shots (org_id, shoot_id, beat, description, sort_order) values (o, s, 'problem', 'a', 900) returning id into l;
  insert into public.broll_shots (org_id, shoot_id, beat, description, sort_order, same_as) values (o, s, 'product', 'x', 901, l) returning id into f;
  select description into d from public.broll_shots where id = f;
  assert d = 'a', 'follower takes the lead description: ' || d;
  update public.broll_shots set description = 'b' where id = l;
  select description into d from public.broll_shots where id = f;
  assert d = 'b', 'lead description syncs: ' || d;
  update public.broll_shots set description = 'z' where id = f;
  select description into d from public.broll_shots where id = f;
  assert d = 'b', 'a follower keeps the lead description: ' || d;
  insert into public.broll_shots (org_id, shoot_id, beat, description, sort_order, same_as) values (o, s, 'result', '', 902, f) returning id into g;
  select same_as into sa from public.broll_shots where id = g;
  assert sa = l, 'pointing at a follower points at its lead';
  delete from public.broll_shots where id = l;
  select same_as into sa from public.broll_shots where id = f;
  assert sa is null, 'the next shot leads';
  select same_as into sa from public.broll_shots where id = g;
  assert sa = f, 'the rest follow the new lead';
  begin
    update public.broll_shots set same_as = f where id = f;
    assert false, 'a shot can''t be its own lead';
  exception when raise_exception then null;
  end;
  raise notice 'broll bin ok';
end $$;
select 'ok' as result;
rollback;
