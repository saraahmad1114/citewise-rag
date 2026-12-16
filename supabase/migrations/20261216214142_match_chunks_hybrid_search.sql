-- Hybrid search: the nearest chunks by embedding and the best full-text
-- matches, merged with reciprocal rank fusion (score = sum of 1 / (k + rank)).
-- A chunk found by both searches ranks above one found by only one.
-- The text search ORs the question's words (after stemming and dropping stop
-- words), because questions rarely contain every word of the answer.

create or replace function public.match_chunks(
  query_embedding extensions.vector(1024),
  query_text text,
  match_count int default 8,
  candidates int default 40,
  rrf_k int default 60
)
returns table (
  chunk_id bigint,
  document_id text,
  title text,
  source_url text,
  page int,
  content text,
  score double precision,
  vector_rank int,
  text_rank int
)
language sql
stable
set search_path = public, extensions
as $$
  with vector_hits as (
    select c.id, row_number() over (order by c.embedding <=> query_embedding) as rank
    from public.chunks c
    order by c.embedding <=> query_embedding
    limit candidates
  ),
  query_terms as (
    select nullif(array_to_string(array(
             select quote_literal(lexeme)
             from unnest(tsvector_to_array(to_tsvector('english', coalesce(query_text, '')))) as lexeme
           ), ' | '), '')::tsquery as q
  ),
  text_hits as (
    select c.id,
           row_number() over (order by ts_rank_cd(c.fts, qt.q) desc) as rank
    from public.chunks c, query_terms qt
    where qt.q is not null and c.fts @@ qt.q
    order by ts_rank_cd(c.fts, qt.q) desc
    limit candidates
  ),
  fused as (
    select coalesce(v.id, t.id) as id,
           (coalesce(1.0 / (rrf_k + v.rank), 0) + coalesce(1.0 / (rrf_k + t.rank), 0))::double precision as score,
           v.rank::int as vector_rank,
           t.rank::int as text_rank
    from vector_hits v
    full outer join text_hits t on t.id = v.id
  )
  select c.id, c.document_id, d.title, d.source_url, c.page, c.content,
         f.score, f.vector_rank, f.text_rank
  from fused f
  join public.chunks c on c.id = f.id
  join public.documents d on d.id = c.document_id
  order by f.score desc, c.id
  limit match_count;
$$;

-- Only the server calls this, with the service role key.
revoke execute on function public.match_chunks(extensions.vector, text, int, int, int) from public, anon, authenticated;
