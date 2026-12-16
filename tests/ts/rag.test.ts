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
