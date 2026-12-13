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

-- Subjects: each user's folders ("Machine Learning", "DBMS"). Every document belongs
-- to one subject, and Claro only searches the subject the user is working in.
create table if not exists public.subjects (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references auth.users (id) on delete cascade,
  name       text        not null check (char_length(btrim(name)) between 1 and 60),
  created_at timestamptz not null default now(),
  unique (user_id, id)
);

create unique index if not exists subjects_user_name_idx on public.subjects (user_id, lower(name));

alter table public.subjects enable row level security;

-- Documents point at a subject of the same user. Documents uploaded before subjects
-- existed have none yet; Claro puts them in a "General" subject the next time it
-- lists the user's subjects.
alter table public.documents add column if not exists subject_id uuid;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'documents_subject_fk') then
    alter table public.documents
      add constraint documents_subject_fk
      foreign key (user_id, subject_id) references public.subjects (user_id, id);
  end if;
end $$;

create index if not exists documents_user_subject_idx on public.documents (user_id, subject_id);

-- Saved chats. A chat belongs to one subject; deleting the subject deletes its chats.
create table if not exists public.chats (
  id         uuid        primary key default gen_random_uuid(),
  user_id    uuid        not null references auth.users (id) on delete cascade,
  subject_id uuid        not null,
  title      text        not null check (char_length(title) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id),
  foreign key (user_id, subject_id) references public.subjects (user_id, id) on delete cascade
);

create index if not exists chats_user_subject_updated_idx on public.chats (user_id, subject_id, updated_at desc);

alter table public.chats enable row level security;

-- One row per question and answer, with its citations and steps, in the order asked.
create table if not exists public.chat_messages (
  id         bigint      generated always as identity primary key,
  user_id    uuid        not null,
  chat_id    uuid        not null,
  message    jsonb       not null,
  created_at timestamptz not null default now(),
  foreign key (user_id, chat_id) references public.chats (user_id, id) on delete cascade
);

create index if not exists chat_messages_chat_idx on public.chat_messages (user_id, chat_id, id);

alter table public.chat_messages enable row level security;

-- Private bucket for the original files, stored as <user_id>/<document_id><ext>.
insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 52428800)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;
