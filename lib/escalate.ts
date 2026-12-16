// The escalate_to_human tool. Claude proposes a hand-off; nothing is sent
// until the person confirms on the card in the chat page.
import type Anthropic from "@anthropic-ai/sdk";

export const ESCALATE_TOOL: Anthropic.Beta.BetaTool = {
  name: "escalate_to_human",
  description:
    "Offer to pass the conversation to a person on the Citewise team. Use it when the person asks to talk to a human, " +
    "or needs help these documents can't give, such as advice about their own health situation or test results. " +
    "Calling it only shows the person a card asking whether to send the request; they decide. " +
    "Answer what the documents do cover first, in text, then call the tool.",
  input_schema: {
    type: "object",
    properties: {
      reason: { type: "string", description: "Why a person should follow up, in one sentence." },
      summary: { type: "string", description: "What the person needs, in two or three sentences, for the team member who reads it." },
    },
    required: ["reason", "summary"],
    additionalProperties: false,
  },
  strict: true,
  eager_input_streaming: true,
};

export type EscalationProposal = { reason: string; summary: string };

const LIMITS = { reason: 500, summary: 1000, question: 2000, email: 254 } as const;

/** Validates the tool input Claude produced; eager streaming can leave it truncated. */
export function parseEscalationInput(input: unknown): EscalationProposal | null {
  const { reason, summary } = (input ?? {}) as Record<string, unknown>;
  if (typeof reason !== "string" || typeof summary !== "string") return null;
  const r = reason.trim();
  const s = summary.trim();
  if (!r || !s || r.length > LIMITS.reason || s.length > LIMITS.summary) return null;
  return { reason: r, summary: s };
}

export type EscalationRequest = EscalationProposal & { question: string; contactEmail: string | null };

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Validates the confirmed request the chat page posts to /api/escalate. */
export function parseEscalationRequest(body: unknown): EscalationRequest | { error: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const proposal = parseEscalationInput(b);
  if (!proposal) return { error: "reason and summary are required" };
  if (typeof b.question !== "string" || !b.question.trim() || b.question.length > LIMITS.question) {
    return { error: "question is required" };
  }
  let contactEmail: string | null = null;
  if (b.contactEmail != null && b.contactEmail !== "") {
    if (typeof b.contactEmail !== "string" || b.contactEmail.length > LIMITS.email || !EMAIL.test(b.contactEmail.trim())) {
      return { error: "contact email doesn't look right" };
    }
    contactEmail = b.contactEmail.trim();
  }
  return { ...proposal, question: b.question.trim(), contactEmail };
}

export function escalationEmailText(req: EscalationRequest, id: number): string {
  return [
    `Escalation #${id}`,
    "",
    `Reason: ${req.reason}`,
    "",
    `Summary: ${req.summary}`,
    "",
    `Question: ${req.question}`,
    "",
    `Reply to: ${req.contactEmail ?? "(no contact email given)"}`,
  ].join("\n");
}
