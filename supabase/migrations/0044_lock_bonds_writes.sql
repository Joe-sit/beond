-- Second half of 0043. Run only once the web app that calls create_bond is live:
-- older bundles insert into `bonds` directly and will fail after this.
--
-- The shared catalog becomes read-only for browsers. Writes come from
-- create_bond (new symbols) and the edge functions (service role).
drop policy if exists "bonds insert" on public.bonds;
drop policy if exists "demo update bonds" on public.bonds;

revoke insert, update, delete, truncate, references, trigger
  on public.bonds from anon, authenticated;
