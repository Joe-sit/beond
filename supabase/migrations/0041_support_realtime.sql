-- Live support chat.
--
-- Users watch the table itself; row-level security limits them to their own rows.
do $$ begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'support_messages'
  ) then
    alter publication supabase_realtime add table public.support_messages;
  end if;
end $$;

-- Admins are not known to the database, so they cannot watch other people's rows.
-- They get an empty "something changed" ping and reload through support-admin,
-- which checks who they are. The channel is public, hence no name and no text.
create or replace function public.support_ping()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform realtime.send('{}'::jsonb, 'changed', 'support-inbox', false);
  return null;
exception when others then
  return null; -- a missed ping must never block the message itself
end $$;
revoke execute on function public.support_ping() from public, anon, authenticated;

drop trigger if exists support_ping on public.support_messages;
create trigger support_ping after insert on public.support_messages
  for each row execute function public.support_ping();
