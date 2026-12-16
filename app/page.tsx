"use client";

import { useRef, useState } from "react";

type SourceMeta = {
  chunkId: number;
  documentId: string;
  title: string;
  sourceUrl: string;
  page: number;
  score: number;
};

type Proposal = { reason: string; summary: string };

type Turn = {
  role: "user" | "assistant";
  content: string;
  sources?: SourceMeta[];
  error?: string;
  escalation?: Proposal;
  question?: string;
};

const EXAMPLES = [
  "How much sodium should adults have per day?",
  "Is it safe to eat deli meat while pregnant?",
  "How long can cooked food sit out before it should be thrown away?",
];

function pageLink(s: SourceMeta) {
  return `${s.sourceUrl.split("#")[0]}#page=${s.page}`;
}

function Answer({ text, sources }: { text: string; sources: SourceMeta[] }) {
  const parts = text.split(/(\[\d{1,2}\])/g);
  return (
    <p className="whitespace-pre-wrap leading-7">
      {parts.map((part, i) => {
        const m = part.match(/^\[(\d{1,2})\]$/);
        const s = m ? sources[Number(m[1]) - 1] : undefined;
        if (!s) return <span key={i}>{part}</span>;
        return (
          <a
            key={i}
            href={pageLink(s)}
            target="_blank"
            rel="noopener noreferrer"
            title={`${s.title}, page ${s.page}`}
            className="mx-0.5 rounded bg-emerald-100 px-1 text-xs font-semibold text-emerald-800 no-underline hover:bg-emerald-200 dark:bg-emerald-900 dark:text-emerald-100"
          >
            {m![1]}
          </a>
        );
      })}
    </p>
  );
}

function SourceList({ text, sources }: { text: string; sources: SourceMeta[] }) {
  const cited = new Set([...text.matchAll(/\[(\d{1,2})\]/g)].map((m) => Number(m[1])));
  const shown = sources.map((s, i) => ({ s, n: i + 1 })).filter(({ n }) => cited.has(n));
  if (shown.length === 0) return null;
  return (
    <ol className="mt-3 space-y-1 border-t border-zinc-200 pt-3 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
      {shown.map(({ s, n }) => (
        <li key={n}>
          <span className="font-semibold">[{n}]</span>{" "}
          <a href={pageLink(s)} target="_blank" rel="noopener noreferrer" className="underline">
            {s.title}
          </a>
          , page {s.page}
        </li>
      ))}
    </ol>
  );
}

function EscalationCard({ proposal, question }: { proposal: Proposal; question: string }) {
  const [email, setEmail] = useState("");
  const [state, setState] = useState<"ask" | "sending" | "sent" | "declined" | "failed">("ask");
  const [note, setNote] = useState("");

  async function send() {
    setState("sending");
    try {
      const res = await fetch("/api/escalate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...proposal, question, contactEmail: email.trim() || null }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setNote(body.error ?? "Couldn't send the request.");
        setState("failed");
        return;
      }
      setState("sent");
    } catch {
      setNote("Couldn't reach the server.");
      setState("failed");
    }
  }

  if (state === "declined") return <p className="mt-3 text-sm text-zinc-500">Okay, nothing was sent.</p>;
  if (state === "sent")
    return <p className="mt-3 text-sm text-emerald-700">Sent. Someone from the team will follow up{email ? " by email" : ""}.</p>;

  return (
    <div className="mt-4 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-700 dark:bg-amber-950">
      <p className="font-semibold">Send this to a person on the team?</p>
      <p className="mt-1 text-zinc-700 dark:text-zinc-300">{proposal.summary}</p>
      <input
        type="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
        maxLength={254}
        placeholder="Your email, if you'd like a reply (optional)"
        className="mt-3 w-full rounded-lg border border-zinc-300 bg-white px-3 py-2 dark:border-zinc-700 dark:bg-zinc-950"
      />
      <div className="mt-3 flex gap-2">
        <button
          onClick={send}
          disabled={state === "sending"}
          className="rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white disabled:opacity-50"
        >
          {state === "sending" ? "Sending…" : "Send to the team"}
        </button>
        <button onClick={() => setState("declined")} className="rounded-lg px-3 py-1.5 text-zinc-600 dark:text-zinc-400">
          No thanks
        </button>
      </div>
      {state === "failed" && <p className="mt-2 text-red-600">{note}</p>}
    </div>
  );
}

export default function Home() {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const bottom = useRef<HTMLDivElement>(null);

  async function ask(question: string) {
    const q = question.trim();
    if (!q || busy) return;
    const history = [...turns.filter((t) => !t.error && t.content), { role: "user" as const, content: q }];
    setTurns([...history, { role: "assistant", content: "", sources: [], question: q }]);
    setInput("");
    setBusy(true);

    const update = (fn: (t: Turn) => Turn) =>
      setTurns((prev) => [...prev.slice(0, -1), fn(prev[prev.length - 1])]);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messages: history.map(({ role, content }) => ({ role, content })) }),
      });
      if (!res.ok || !res.body) {
        const body = await res.json().catch(() => ({}));
        update((t) => ({ ...t, error: body.error ?? `Request failed (${res.status})` }));
        return;
      }
      const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += value;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.trim()) continue;
          const e = JSON.parse(line);
          if (e.type === "sources") update((t) => ({ ...t, sources: e.sources }));
          else if (e.type === "text") update((t) => ({ ...t, content: t.content + e.text }));
          else if (e.type === "escalation") update((t) => ({ ...t, escalation: e.proposal }));
          else if (e.type === "error") update((t) => ({ ...t, error: e.message }));
        }
      }
    } catch {
      update((t) => ({ ...t, error: "Couldn't reach the server." }));
    } finally {
      setBusy(false);
      bottom.current?.scrollIntoView({ behavior: "smooth" });
    }
  }

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-3xl flex-col px-4 py-8">
      <header className="mb-6">
        <h1 className="text-2xl font-semibold">Citewise</h1>
        <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
          Ask about U.S. government nutrition and food safety guidance. Every answer cites the page it came from.
          General information only, not medical advice.
        </p>
      </header>

      <section className="flex-1 space-y-6">
        {turns.length === 0 && (
          <div className="space-y-2">
            <p className="text-sm text-zinc-500">Try one of these:</p>
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                onClick={() => ask(ex)}
                className="block w-full rounded-lg border border-zinc-200 px-4 py-2 text-left text-sm hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-900"
              >
                {ex}
              </button>
            ))}
          </div>
        )}
        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="ml-auto max-w-[85%] rounded-2xl bg-zinc-900 px-4 py-2 text-white dark:bg-zinc-100 dark:text-zinc-900">
              {t.content}
            </div>
          ) : (
            <div key={i} className="rounded-2xl border border-zinc-200 px-4 py-3 dark:border-zinc-700">
              {t.content ? (
                <>
                  <Answer text={t.content} sources={t.sources ?? []} />
                  <SourceList text={t.content} sources={t.sources ?? []} />
                </>
              ) : t.escalation ? null : !t.error ? (
                <p className="text-sm text-zinc-500">Searching the documents…</p>
              ) : null}
              {t.escalation && <EscalationCard proposal={t.escalation} question={t.question ?? ""} />}
              {t.error && <p className="text-sm text-red-600">{t.error}</p>}
            </div>
          ),
        )}
        <div ref={bottom} />
      </section>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask(input);
        }}
        className="sticky bottom-0 mt-6 flex gap-2 bg-white py-3 dark:bg-black"
      >
        <input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          maxLength={2000}
          placeholder="Ask a question about the documents"
          className="flex-1 rounded-lg border border-zinc-300 px-3 py-2 dark:border-zinc-700 dark:bg-zinc-950"
        />
        <button
          type="submit"
          disabled={busy || !input.trim()}
          className="rounded-lg bg-emerald-700 px-4 py-2 font-medium text-white disabled:opacity-50"
        >
          Ask
        </button>
      </form>
    </main>
  );
}
