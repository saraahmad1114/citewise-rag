// POST /api/chat: retrieve excerpts, then stream Claude's cited answer as NDJSON.
// Events: {type:"sources"}, {type:"text"}, {type:"done"}, {type:"error"}.
import Anthropic from "@anthropic-ai/sdk";
import { buildUserMessage, parseTurns, searchQuery, SYSTEM_PROMPT, type Source } from "@/lib/rag";
import { embedQuery, missingEnv, searchChunks } from "@/lib/retrieve";

export const maxDuration = 60;

const MODEL = "claude-opus-5-5";

type Event =
  | { type: "sources"; sources: Omit<Source, "content">[] }
  | { type: "text"; text: string }
  | { type: "done"; stopReason: string | null }
  | { type: "error"; message: string };

function json(status: number, message: string) {
  return Response.json({ error: message }, { status });
}

export async function POST(request: Request) {
  const missing = missingEnv();
  if (missing.length > 0) return json(503, `Server is missing settings: ${missing.join(", ")}`);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json(400, "Body must be JSON");
  }
  const parsed = parseTurns(body);
  if ("error" in parsed) return json(400, parsed.error);
  const { turns } = parsed;
  const question = turns.at(-1)!.content;

  let sources: Source[];
  try {
    const query = searchQuery(turns);
    sources = await searchChunks(query, await embedQuery(query));
  } catch (err) {
    console.error("retrieval failed", err);
    return json(502, "Search is unavailable right now. Please try again.");
  }

  // Earlier turns go in as plain text; only the latest question carries excerpts.
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    ...turns.slice(0, -1).map((t) => ({ role: t.role, content: t.content })),
    { role: "user", content: buildUserMessage(question, sources) },
  ];

  const client = new Anthropic();
  const encoder = new TextEncoder();

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (e: Event) => controller.enqueue(encoder.encode(JSON.stringify(e) + "\n"));
      send({ type: "sources", sources: sources.map((s) => ({ chunkId: s.chunkId, documentId: s.documentId, title: s.title, sourceUrl: s.sourceUrl, page: s.page, score: s.score })) });
      try {
        const response = client.beta.messages.stream(
          {
            model: MODEL,
            max_tokens: 2000,
            output_config: { effort: "medium" },
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            system: SYSTEM_PROMPT,
            messages,
          },
          { signal: request.signal },
        );
        for await (const event of response) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            send({ type: "text", text: event.delta.text });
          }
        }
        const final = await response.finalMessage();
        if (final.stop_reason === "refusal") {
          send({ type: "text", text: "\n\nI can't help with that one. Try asking about the nutrition guidance in these documents." });
        }
        send({ type: "done", stopReason: final.stop_reason });
      } catch (err) {
        if (err instanceof Anthropic.APIError) {
          console.error("claude error", err.status, err.message);
          send({ type: "error", message: err.status === 429 ? "Too many requests right now. Please wait a moment." : "The model is unavailable right now. Please try again." });
        } else if (!request.signal.aborted) {
          console.error("stream failed", err);
          send({ type: "error", message: "Something went wrong while answering." });
        }
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
