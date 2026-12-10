"use client";

import { useEffect, useRef, useState } from "react";
import { api, type ChatAnswer, type Citation, type DocumentSummary } from "@/lib/api";

interface Message {
  question: string;
  answer?: ChatAnswer;
  error?: string;
}

export function Chat({ docs }: { docs: DocumentSummary[] }) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [question, setQuestion] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedScope, setScope] = useState<string>("all");
  const endRef = useRef<HTMLDivElement>(null);
  const ready = docs.filter((d) => d.version !== null);
  // A scope whose document was deleted falls back to all documents.
  const scope = ready.some((d) => d.id === selectedScope) ? selectedScope : "all";

  // Block body on purpose: scrollIntoView() returns a Promise in current browsers,
  // and an effect must return nothing or a cleanup function.
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  async function ask(e: React.FormEvent) {
    e.preventDefault();
    const q = question.trim();
    if (!q || busy) return;
    setQuestion("");
    setBusy(true);
    const history = messages
      .filter((m) => m.answer?.status === "answered")
      .slice(-3)
      .map((m) => ({ question: m.question, answer: m.answer!.answer }));
    setMessages((m) => [...m, { question: q }]);
    try {
      const answer = await api.ask(q, history, scope === "all" ? undefined : [scope]);
      setMessages((m) => m.map((msg, i) => (i === m.length - 1 ? { ...msg, answer } : msg)));
    } catch (err) {
      setMessages((m) => m.map((msg, i) => (i === m.length - 1 ? { ...msg, error: (err as Error).message } : msg)));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto px-6 py-6">
        <div className="mx-auto max-w-3xl space-y-8">
          {messages.length === 0 && (
            <div className="mt-16 text-center text-stone-500">
              <p className="text-lg text-stone-700">Ask a question about your documents.</p>
              <p className="mt-2 text-sm">
                Answers come only from what you uploaded, with the exact passage for each claim. If the documents
                don&apos;t say, you&apos;ll be told so.
              </p>
              {ready.length === 0 && <p className="mt-4 text-sm">Upload a document on the left to get started.</p>}
            </div>
          )}
          {messages.map((m, i) => (
            <div key={i} className="space-y-3">
              <div className="flex justify-end">
                <p className="max-w-[80%] rounded-2xl bg-stone-900 px-4 py-2 text-sm whitespace-pre-wrap text-white">
                  {m.question}
                </p>
              </div>
              {m.answer && <Answer answer={m.answer} />}
              {m.error && <p className="text-sm text-red-700">{m.error}</p>}
              {!m.answer && !m.error && <p className="text-sm text-stone-500">Searching your documents…</p>}
            </div>
          ))}
          <div ref={endRef} />
        </div>
      </div>

      <form onSubmit={ask} className="border-t border-stone-200 bg-white p-4">
        <div className="mx-auto flex max-w-3xl gap-2">
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value)}
            className="max-w-48 rounded-md border border-stone-300 bg-white px-2 text-sm"
            aria-label="Search in"
          >
            <option value="all">All documents</option>
            {ready.map((d) => (
              <option key={d.id} value={d.id}>
                {d.title}
              </option>
            ))}
          </select>
          <input
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            placeholder={ready.length ? "Ask a question…" : "Upload a document first"}
            disabled={!ready.length}
            maxLength={2000}
            className="min-w-0 flex-1 rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500 disabled:bg-stone-100"
          />
          <button
            disabled={busy || !question.trim() || !ready.length}
            className="rounded-md bg-stone-900 px-4 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-40"
          >
            Ask
          </button>
        </div>
      </form>
    </section>
  );
}

function Answer({ answer }: { answer: ChatAnswer }) {
  const [open, setOpen] = useState<number | null>(null);

  if (answer.status === "not_found") {
    return (
      <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        {answer.answer}
      </div>
    );
  }

  // Turn [n] markers into buttons that open the matching source.
  const parts = answer.answer.split(/(\[\d+\])/g);
  return (
    <div className="rounded-xl border border-stone-200 bg-white px-4 py-3">
      <p className="text-sm leading-relaxed whitespace-pre-wrap">
        {parts.map((part, i) => {
          const m = part.match(/^\[(\d+)\]$/);
          if (!m) return <span key={i}>{part}</span>;
          const n = Number(m[1]);
          return (
            <button
              key={i}
              onClick={() => setOpen(open === n ? null : n)}
              className="mx-0.5 rounded bg-stone-200 px-1 align-super text-[10px] font-semibold text-stone-700 hover:bg-stone-300"
            >
              {n}
            </button>
          );
        })}
      </p>

      <div className="mt-3 space-y-2 border-t border-stone-100 pt-3">
        <p className="text-xs font-medium text-stone-500 uppercase">Sources</p>
        {answer.citations.map((c) => (
          <Source key={c.n} c={c} open={open === c.n} onToggle={() => setOpen(open === c.n ? null : c.n)} />
        ))}
      </div>
    </div>
  );
}

function Source({ c, open, onToggle }: { c: Citation; open: boolean; onToggle: () => void }) {
  return (
    <div className={`rounded-lg border text-sm ${open ? "border-stone-400" : "border-stone-200"}`}>
      <button onClick={onToggle} className="flex w-full items-start gap-2 px-3 py-2 text-left">
        <span className="mt-0.5 rounded bg-stone-200 px-1.5 text-[10px] font-semibold">{c.n}</span>
        <span className="min-w-0 flex-1">
          <span className="font-medium">{c.documentTitle}</span>
          <span className="text-stone-500">
            {c.page !== null && ` · page ${c.page}`} · version {c.version}
          </span>
          <span className="mt-1 block text-stone-700 italic">“{c.quote}”</span>
        </span>
        <span className="text-xs text-stone-400">{open ? "Hide" : "Show passage"}</span>
      </button>
      {open && (
        <pre className="mx-3 mb-3 max-h-72 overflow-auto rounded bg-stone-50 p-3 font-sans text-xs leading-relaxed whitespace-pre-wrap text-stone-700">
          <Highlight text={c.passage} quote={c.quote} />
        </pre>
      )}
    </div>
  );
}

/** Highlights the quoted span inside the passage when it can be found verbatim. */
function Highlight({ text, quote }: { text: string; quote: string }) {
  const idx = text.toLowerCase().indexOf(quote.toLowerCase());
  if (idx < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, idx)}
      <mark className="rounded bg-yellow-200 px-0.5">{text.slice(idx, idx + quote.length)}</mark>
      {text.slice(idx + quote.length)}
    </>
  );
}
