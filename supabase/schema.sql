-- Claro accounts: run once in Supabase → SQL Editor → New query → Run.
-- Safe to run again.

-- One row per document per user. The same file uploaded by two users is two rows.
create table if not exists public.documents (
  user_id           uuid        not null references auth.users (id) on delete cascade,
  document_id       text        not null check (document_id ~ '^[0-9a-f]{64}$'),
  original_filename text        not null,
  stored_filename   text,
  file_extension    text,
  size_bytes        bigint,
  size_mb           double precision,
  total_pages       integer,
  total_chunks      integer,
  status            text        not null default 'ready',
  summary           text,
  key_topics        jsonb,
  uploaded_at       timestamptz not null default now(),
  primary key (user_id, document_id)
);

create index if not exists documents_user_uploaded_idx on public.documents (user_id, uploaded_at desc);

-- Row-level security on, with no policies: the browser's public anon key can read or
-- write nothing here. Only the Claro backend, using the service-role key, can, and it
-- always filters by the signed-in user's id.
alter table public.documents enable row level security;

-- Private bucket for the original files, stored as <user_id>/<document_id><ext>.
insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;
