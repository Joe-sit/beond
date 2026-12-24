-- Q&A threads: a question and its answer, written by an admin at /admin/qa and
-- read by anyone at /learn/qa.
create table if not exists public.qa_threads (
  id           uuid primary key default gen_random_uuid(),
  slug         text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  question     text not null check (char_length(question) between 1 and 200),
  -- Light markup (## heading, - list, 1. step, > note), parsed by src/lib/qa.ts.
  answer       text not null default '' check (char_length(answer) <= 20000),
  published    boolean not null default false,
  pinned       boolean not null default false,
  -- First time it went public. Survives unpublishing, so re-publishing an old
  -- thread does not push it back to the top of the list.
  published_at timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  check (not published or (published_at is not null and char_length(answer) > 0))
);

create index if not exists qa_threads_public_idx
  on public.qa_threads (pinned desc, published_at desc) where published;

alter table public.qa_threads enable row level security;

-- Published threads are public. Drafts are visible to nobody through the API,
-- and no write policy exists: both go through the qa-admin edge function, which
-- checks the admin allowlist and uses service_role.
drop policy if exists "qa_threads read published" on public.qa_threads;
create policy "qa_threads read published" on public.qa_threads
  for select to anon, authenticated using (published);

revoke all on public.qa_threads from anon, authenticated;
grant select on public.qa_threads to anon, authenticated;
grant select, insert, update, delete on public.qa_threads to service_role;
