-- Support chat: a user writes on the web app, an admin answers at /admin/support.
-- One conversation per user, so there is no separate threads table.
create table if not exists public.support_messages (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null default public.current_public_user_id()
             references public.users(id) on delete cascade,
  from_admin boolean not null default false,
  body       text not null check (char_length(btrim(body)) between 1 and 2000),
  created_at timestamptz not null default now(),
  -- When the user saw an admin's reply. Unused on the user's own messages.
  read_at    timestamptz
);

create index if not exists support_messages_user_idx
  on public.support_messages (user_id, created_at);
create index if not exists support_messages_recent_idx
  on public.support_messages (created_at desc);

alter table public.support_messages enable row level security;

drop policy if exists "support read own" on public.support_messages;
create policy "support read own" on public.support_messages
  for select to authenticated using (user_id = public.current_public_user_id());

drop policy if exists "support send own" on public.support_messages;
create policy "support send own" on public.support_messages
  for insert to authenticated
  with check (user_id = public.current_public_user_id() and not from_admin);

drop policy if exists "support mark reply read" on public.support_messages;
create policy "support mark reply read" on public.support_messages
  for update to authenticated
  using (user_id = public.current_public_user_id() and from_admin)
  with check (user_id = public.current_public_user_id() and from_admin);

-- Column grants keep the rest out of reach: a user supplies only the text, and
-- can change only read_at. Replies are written by service_role (support-admin).
revoke all on public.support_messages from anon, authenticated;
grant select, insert (body), update (read_at) on public.support_messages to authenticated;
grant select, insert on public.support_messages to service_role;

-- Flood guard: 30 messages an hour from one user.
create or replace function public.support_rate_limit()
returns trigger language plpgsql set search_path = '' as $$
begin
  if not new.from_admin and (
    select count(*) from public.support_messages
    where user_id = new.user_id and not from_admin
      and created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'support_rate_limit' using errcode = 'P0001';
  end if;
  return new;
end $$;

drop trigger if exists support_rate_limit on public.support_messages;
create trigger support_rate_limit before insert on public.support_messages
  for each row execute function public.support_rate_limit();
