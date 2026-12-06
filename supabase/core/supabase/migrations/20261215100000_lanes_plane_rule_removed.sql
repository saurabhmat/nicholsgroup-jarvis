-- T-376 (decision D-117, Saurabh, Dec 6, 2026: "Shared database for good"): one company's code is no longer forced onto the separate `nl` data plane.
--
-- Before: core.lanes carried `check (code <> 'NL' or data_plane = 'nl')` (migration 20261031041722, architecture 5.2: that company's data was to live in its own
-- isolated database project, which was never created). The lane router lists and opens only `core`-plane lanes, and the group view takes only `core`-plane
-- lanes, so that company could not be listed, opened or shown in the group.
-- Now: the rule is removed. Which plane a lane is on is a setting of its row (rule 2: no company code in a database rule either). A lane on the shared
-- database is separated from the others by the same means as every other lane: `lane_id` on every row, the row rules (RLS) and the lane router.
-- This migration changes NO row: it moves no lane and enables none. Moving a lane to `core` and switching it on is an operator step in production
-- (docs/runbooks/enable-lane-mail.md, "Add a company with its menu and nothing connected").
-- Kept: `data_plane in ('core', 'nl')`. A lane that is on `nl` is still refused by the router ("data plane not configured") and is still never in the group.
--
-- The rule is found by what it says, not by its generated name, so the same statement works where the name differs.
do $$
declare
  r record;
begin
  for r in
    select c.conname
      from pg_constraint c
     where c.conrelid = 'core.lanes'::regclass
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ~ 'code\s*<>'
       and pg_get_constraintdef(c.oid) ilike '%data_plane%'
  loop
    execute format('alter table core.lanes drop constraint %I', r.conname);
  end loop;
end
$$;
