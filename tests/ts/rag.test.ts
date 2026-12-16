import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSourcesBlock, citedNumbers, pageLink, parseTurns, searchQuery, type Source } from "../../lib/rag.ts";

const src = (n: number): Source => ({
  chunkId: n, documentId: `d${n}`, title: `Doc "${n}"`, sourceUrl: `https://example.gov/${n}.pdf`, page: n, content: `text ${n}`, score: 0.1,
});

test("citedNumbers keeps valid numbers in order without repeats", () => {
  assert.deepEqual(citedNumbers("A [2]. B [1][2]. C [9].", 3), [2, 1]);
});

test("pageLink replaces any existing fragment", () => {
  assert.equal(pageLink("https://x.gov/a.pdf#foo", 4), "https://x.gov/a.pdf#page=4");
});

test("sources block numbers excerpts and escapes titles", () => {
  const block = buildSourcesBlock([src(1), src(2)]);
  assert.match(block, /<source n="2" title="Doc &quot;2&quot;" page="2">/);
  assert.match(buildSourcesBlock([]), /no matching excerpts/);
});

test("parseTurns validates shape and length", () => {
  assert.ok("error" in parseTurns({}));
  assert.ok("error" in parseTurns({ messages: [{ role: "system", content: "x" }] }));
  assert.ok("error" in parseTurns({ messages: [{ role: "user", content: "x".repeat(2001) }] }));
  assert.ok("error" in parseTurns({ messages: [{ role: "user", content: "a" }, { role: "assistant", content: "b" }] }));
  const ok = parseTurns({ messages: [{ role: "user", content: "hi" }] });
  assert.ok("turns" in ok && ok.turns.length === 1);
});

test("searchQuery adds the previous question for short follow-ups", () => {
  const turns = [
    { role: "user" as const, content: "How much sodium per day?" },
    { role: "assistant" as const, content: "2,300 mg [1]." },
    { role: "user" as const, content: "And for kids?" },
  ];
  assert.equal(searchQuery(turns), "How much sodium per day?\nAnd for kids?");
});

import { escalationEmailText, parseEscalationInput, parseEscalationRequest } from "../../lib/escalate.ts";

test("escalation input must have both fields within limits", () => {
  assert.deepEqual(parseEscalationInput({ reason: " r ", summary: "s" }), { reason: "r", summary: "s" });
  assert.equal(parseEscalationInput({ reason: "r" }), null);
  assert.equal(parseEscalationInput({ reason: "r", summary: "x".repeat(1001) }), null);
  assert.equal(parseEscalationInput(null), null);
});

test("escalation request checks question and optional email", () => {
  const base = { reason: "r", summary: "s", question: "q" };
  const ok = parseEscalationRequest({ ...base, contactEmail: "" });
  assert.ok(!("error" in ok) && ok.contactEmail === null);
  assert.ok("error" in parseEscalationRequest({ ...base, contactEmail: "not-an-email" }));
  assert.ok("error" in parseEscalationRequest({ reason: "r", summary: "s" }));
  const withEmail = parseEscalationRequest({ ...base, contactEmail: "a@b.co" });
  assert.ok(!("error" in withEmail) && escalationEmailText(withEmail, 7).includes("Reply to: a@b.co"));
});

import { clientIp, limitKey, CHAT_PER_IP, CHAT_DAILY } from "../../lib/ratelimit.ts";
import { Trace, toOtlp } from "../../lib/trace.ts";

test("clientIp takes the first forwarded address", () => {
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 10.0.0.1" })), "1.2.3.4");
  assert.equal(clientIp(new Headers({ "x-real-ip": "5.6.7.8" })), "5.6.7.8");
  assert.equal(clientIp(new Headers()), "unknown");
});

test("limit keys hash the IP and never contain it", () => {
  const key = limitKey(CHAT_PER_IP, "1.2.3.4");
  assert.ok(key.startsWith("chat:ip:") && !key.includes("1.2.3.4"));
  assert.equal(limitKey(CHAT_PER_IP, "1.2.3.4"), key);
  assert.equal(limitKey(CHAT_DAILY), "chat:day");
});

test("toOtlp builds parent links, nanosecond times and typed attributes", () => {
  const t = new Trace();
  const root = t.span("chat", { "langfuse.trace.name": "chat" });
  const child = t.span("claude", { "langfuse.observation.type": "generation", n: 3, ok: true }, root);
  t.end(child);
  t.end(root);
  const spans = toOtlp(t).resourceSpans[0].scopeSpans[0].spans;
  assert.equal(spans.length, 2);
  assert.equal(spans[1].parentSpanId, root.spanId);
  assert.equal(spans[0].traceId.length, 32);
  assert.match(spans[0].startTimeUnixNano, /^\d{19}$/);
  assert.deepEqual(spans[1].attributes.find((a) => a.key === "n")?.value, { intValue: "3" });
  assert.deepEqual(spans[1].attributes.find((a) => a.key === "ok")?.value, { boolValue: true });
});
