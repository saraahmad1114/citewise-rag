// Minimal tracing to Langfuse over its OpenTelemetry endpoint (OTLP/HTTP JSON).
// Does nothing unless LANGFUSE_SECRET_KEY and LANGFUSE_PROJECT_ID are set.
// No SDK: a request's spans are collected in memory and sent once, after the response.

type AttrValue = string | number | boolean;
export type SpanRecord = {
  spanId: string;
  parentSpanId?: string;
  name: string;
  start: number; // epoch ms
  end?: number;
  attributes: Record<string, AttrValue>;
  error?: boolean;
};

const hex = (bytes: number) =>
  Array.from(crypto.getRandomValues(new Uint8Array(bytes)), (b) => b.toString(16).padStart(2, "0")).join("");

// Keep traces readable and bounded; excerpts can be long.
const clip = (s: string, max = 8000) => (s.length > max ? `${s.slice(0, max)}…` : s);

export class Trace {
  readonly traceId = hex(16);
  readonly spans: SpanRecord[] = [];

  span(name: string, attributes: Record<string, AttrValue> = {}, parent?: SpanRecord): SpanRecord {
    const span: SpanRecord = { spanId: hex(8), parentSpanId: parent?.spanId, name, start: Date.now(), attributes };
    this.spans.push(span);
    return span;
  }

  end(span: SpanRecord, attributes: Record<string, AttrValue> = {}, error = false) {
    span.end = Date.now();
    Object.assign(span.attributes, attributes);
    span.error = error;
  }

  static json(value: unknown): string {
    return clip(typeof value === "string" ? value : JSON.stringify(value));
  }
}

export function enabled(): boolean {
  return Boolean(process.env.LANGFUSE_SECRET_KEY && process.env.LANGFUSE_PROJECT_ID);
}

const ms2ns = (ms: number) => `${BigInt(Math.round(ms)) * BigInt(1_000_000)}`;

function attr(key: string, value: AttrValue) {
  if (typeof value === "boolean") return { key, value: { boolValue: value } };
  if (typeof value === "number") {
    return Number.isInteger(value) ? { key, value: { intValue: String(value) } } : { key, value: { doubleValue: value } };
  }
  return { key, value: { stringValue: value } };
}

/** OTLP/JSON body for one trace. */
export function toOtlp(trace: Trace, serviceName = "citewise") {
  const now = Date.now();
  return {
    resourceSpans: [
      {
        resource: { attributes: [attr("service.name", serviceName)] },
        scopeSpans: [
          {
            scope: { name: "citewise" },
            spans: trace.spans.map((s) => ({
              traceId: trace.traceId,
              spanId: s.spanId,
              ...(s.parentSpanId ? { parentSpanId: s.parentSpanId } : {}),
              name: s.name,
              kind: 1,
              startTimeUnixNano: ms2ns(s.start),
              endTimeUnixNano: ms2ns(s.end ?? now),
              attributes: Object.entries(s.attributes).map(([k, v]) => attr(k, v)),
              status: { code: s.error ? 2 : 1 },
            })),
          },
        ],
      },
    ],
  };
}

export async function flush(trace: Trace): Promise<void> {
  if (!enabled() || trace.spans.length === 0) return;
  const base = (process.env.LANGFUSE_BASE_URL ?? "https://cloud.langfuse.com").replace(/\/$/, "");
  try {
    const res = await fetch(`${base}/api/public/otel/v1/traces`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${process.env.LANGFUSE_SECRET_KEY}`,
        "langfuse-project-id": process.env.LANGFUSE_PROJECT_ID!,
        "x-langfuse-ingestion-version": "4",
      },
      body: JSON.stringify(toOtlp(trace)),
    });
    if (!res.ok) console.error("langfuse export failed", res.status, (await res.text()).slice(0, 300));
  } catch (err) {
    console.error("langfuse export failed", err);
  }
}

export { clip };
