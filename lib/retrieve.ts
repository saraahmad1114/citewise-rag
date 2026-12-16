// Embeds a question with Voyage and runs the hybrid search function in Supabase.
import { createClient } from "@supabase/supabase-js";
import type { Source } from "./rag";

const EMBED_MODEL = "voyage-4-lite";
const EMBED_DIM = 1024;

export async function embedQuery(text: string): Promise<number[]> {
  const res = await fetch("https://api.voyageai.com/v1/embeddings", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.VOYAGE_API_KEY}`,
    },
    body: JSON.stringify({
      input: [text],
      model: EMBED_MODEL,
      input_type: "query",
      output_dimension: EMBED_DIM,
    }),
  });
  if (!res.ok) throw new Error(`Voyage embeddings failed: ${res.status}`);
  const json = (await res.json()) as { data: { embedding: number[] }[] };
  return json.data[0].embedding;
}

type MatchRow = {
  chunk_id: number;
  document_id: string;
  title: string;
  source_url: string;
  page: number;
  content: string;
  score: number;
};

export async function searchChunks(question: string, embedding: number[], k = 8): Promise<Source[]> {
  const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
  const { data, error } = await supabase.rpc("match_chunks", {
    query_embedding: `[${embedding.join(",")}]`,
    query_text: question,
    match_count: k,
  });
  if (error) throw new Error(`Search failed: ${error.message}`);
  return ((data ?? []) as MatchRow[]).map((r) => ({
    chunkId: r.chunk_id,
    documentId: r.document_id,
    title: r.title,
    sourceUrl: r.source_url,
    page: r.page,
    content: r.content,
    score: r.score,
  }));
}

export function missingEnv(): string[] {
  return ["ANTHROPIC_API_KEY", "VOYAGE_API_KEY", "SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY"].filter(
    (k) => !process.env[k],
  );
}
