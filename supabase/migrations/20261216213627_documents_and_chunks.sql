-- Documents and their text chunks, with a vector index and a full-text index
-- so retrieval can combine semantic and keyword search.
-- Embeddings: Voyage voyage-4-lite at 1024 dimensions.

create extension if not exists vector with schema extensions;

create table public.documents (
  id          text primary key,              -- slug from docs/sources.json
  title       text not null,
  publisher   text,
  year        int,
  source_url  text not null,                 -- public link used for citations
  checksum    text not null,                 -- sha256 of the PDF; ingest skips unchanged files
  page_count  int,
  ingested_at timestamptz not null default now()
);

create table public.chunks (
  id          bigint generated always as identity primary key,
  document_id text not null references public.documents(id) on delete cascade,
  chunk_index int  not null,
  page        int  not null,                 -- 1-based PDF page the chunk starts on
  content     text not null,
  token_count int,
  embedding   extensions.vector(1024) not null,
  fts         tsvector generated always as (to_tsvector('english', content)) stored,
  unique (document_id, chunk_index)
);

create index chunks_embedding_hnsw on public.chunks
  using hnsw (embedding extensions.vector_cosine_ops);
create index chunks_fts_gin on public.chunks using gin (fts);
create index chunks_document_page on public.chunks (document_id, page);

-- Only the server (service role) reads or writes these tables. With RLS on and
-- no policies, the public anon key can't touch them.
alter table public.documents enable row level security;
alter table public.chunks enable row level security;
