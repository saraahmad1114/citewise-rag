// POST /api/chat: retrieve excerpts, then stream Claude's cited answer as NDJSON.
// Events: sources, text, escalation, done, error (one JSON object per line).
import Anthropic from "@anthropic-ai/sdk";
import { after } from "next/server";
import { buildUserMessage, parseTurns, searchQuery, SYSTEM_PROMPT, type Source } from "@/lib/rag";
import { EMBED_MODEL, embedQuery, missingEnv, searchChunks } from "@/lib/retrieve";
import { ESCALATE_TOOL, parseEscalationInput, type EscalationProposal } from "@/lib/escalate";
import { allow, CHAT_DAILY, CHAT_PER_IP, clientIp } from "@/lib/ratelimit";
import { serverClient } from "@/lib/supabase";
import { flush, Trace } from "@/lib/trace";

export const maxDuration = 60;

const MODEL = "claude-opus-5-5";
const MAX_TOKENS = 2000;

type Event =
  | { type: "sources"; sources: Source[] }
  | { type: "text"; text: string }
  | { type: "escalation"; proposal: EscalationProposal }
  | { type: "done"; stopReason: string | null }
  | { type: "error"; message: string };

function json(status: number, message: string, headers?: HeadersInit) {
  return Response.json({ error: message }, { status, headers });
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

  const supabase = serverClient();
  const ip = clientIp(request.headers);
  if (!(await allow(supabase, CHAT_PER_IP, ip))) {
    return json(429, "You've asked a lot of questions in a short time. Please wait a few minutes.", { "Retry-After": "600" });
  }
  if (!(await allow(supabase, CHAT_DAILY))) {
    return json(429, "The demo has reached its daily limit. Please come back tomorrow.", { "Retry-After": "3600" });
  }

  const trace = new Trace();
  const root = trace.span("chat", {
    "langfuse.trace.name": "chat",
    "langfuse.trace.input": question,
    "langfuse.observation.input": question,
  });
  let finished: () => void = () => {};
  const traceDone = new Promise<void>((resolve) => (finished = resolve));
  after(async () => {
    await traceDone;
    await flush(trace);
  });

  let sources: Source[];
  try {
    const query = searchQuery(turns);
    const embedSpan = trace.span("embed query", { "langfuse.observation.type": "embedding", "langfuse.observation.model.name": EMBED_MODEL, "langfuse.observation.input": query }, root);
    const embedding = await embedQuery(query);
    trace.end(embedSpan);
    const searchSpan = trace.span("hybrid search", { "langfuse.observation.type": "retriever", "langfuse.observation.input": query }, root);
    sources = await searchChunks(supabase, query, embedding);
    trace.end(searchSpan, {
      "langfuse.observation.output": Trace.json(sources.map((s) => ({ doc: s.documentId, page: s.page, score: s.score }))),
    });
  } catch (err) {
    console.error("retrieval failed", err);
    trace.end(root, { "langfuse.observation.level": "ERROR" }, true);
    finished();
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
      // Excerpt text is included so the eval runner can judge faithfulness.
      send({ type: "sources", sources });
      const gen = trace.span("claude", {
        "langfuse.observation.type": "generation",
        "langfuse.observation.model.name": MODEL,
        "langfuse.observation.model.parameters": Trace.json({ max_tokens: MAX_TOKENS, effort: "medium" }),
        "langfuse.observation.input": Trace.json(messages),
      }, root);
      let answer = "";
      let failed = false;
      try {
        const response = client.beta.messages.stream(
          {
            model: MODEL,
            max_tokens: MAX_TOKENS,
            output_config: { effort: "medium" },
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            system: SYSTEM_PROMPT,
            tools: [ESCALATE_TOOL],
            messages,
          },
          { signal: request.signal },
        );
        let firstToken = true;
        for await (const event of response) {
          if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
            if (firstToken) {
              gen.attributes["langfuse.observation.completion_start_time"] = new Date().toISOString();
              firstToken = false;
            }
            answer += event.delta.text;
            send({ type: "text", text: event.delta.text });
          }
        }
        const final = await response.finalMessage();
        if (final.stop_reason === "refusal") {
          const note = "\n\nI can't help with that one. Try asking about the nutrition guidance in these documents.";
          answer += note;
          send({ type: "text", text: note });
        }
        // Only act on a finished tool call; a cut-off or refused turn may hold partial input.
        let escalated = false;
        if (final.stop_reason === "tool_use") {
          for (const block of final.content) {
            if (block.type !== "tool_use" || block.name !== ESCALATE_TOOL.name) continue;
            const proposal = parseEscalationInput(block.input);
            if (proposal) {
              escalated = true;
              send({ type: "escalation", proposal });
            } else console.warn("escalate_to_human input failed validation");
          }
        }
        trace.end(gen, {
          "langfuse.observation.output": answer,
          "langfuse.observation.usage_details": Trace.json({ input: final.usage.input_tokens, output: final.usage.output_tokens }),
          "stop_reason": final.stop_reason ?? "none",
          "served_by": final.model,
          escalated,
        });
        send({ type: "done", stopReason: final.stop_reason });
      } catch (err) {
        failed = true;
        trace.end(gen, { "langfuse.observation.level": "ERROR", "langfuse.observation.status_message": String(err).slice(0, 500) }, true);
        if (err instanceof Anthropic.APIError) {
          console.error("claude error", err.status, err.message);
          send({ type: "error", message: err.status === 429 ? "Too many requests right now. Please wait a moment." : "The model is unavailable right now. Please try again." });
        } else if (!request.signal.aborted) {
          console.error("stream failed", err);
          send({ type: "error", message: "Something went wrong while answering." });
        }
      } finally {
        trace.end(root, { "langfuse.observation.output": answer, "langfuse.trace.output": answer }, failed);
        finished();
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-store" },
  });
}
