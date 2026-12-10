import type { AiProvider, Source, Turn } from "../ai/types.ts";
import type { Config } from "../config.ts";
import { toVectorLiteral, type Db } from "../db/index.ts";

const CANDIDATES = 20;
const CONTEXT_CHUNKS = 8;
const RRF_K = 60;

interface ChunkRow {
  id: string;
  document_id: string;
  title: string;
  page: number | null;
  content: string;
  version_no: number;
  sim?: number;
}

export interface Citation {
  n: number;
  documentId: string;
  documentTitle: string;
  version: number;
  page: number | null;
  quote: string;
  /** The full passage the quote was found in, for the "show source" view. */
  passage: string;
}

export interface ChatAnswer {
  status: "answered" | "not_found";
  answer: string;
  citations: Citation[];
}

export const NOT_FOUND_MESSAGE = "I couldn't find an answer to that in your documents.";

export function createChatService(db: Db, ai: AiProvider, config: Config) {
  /**
   * Hybrid search over the user's current document versions only. Ownership and
   * "current version" are enforced inside the SQL, so no other user's chunk and no
   * superseded chunk can ever be a candidate.
   */
  async function retrieve(userId: string, queries: string[], documentIds?: string[]) {
    const docFilter = documentIds?.length ? `AND d.id = ANY($3::uuid[])` : "";
    const params = (first: unknown) => (documentIds?.length ? [userId, first, documentIds] : [userId, first]);

    const base = `FROM chunks c
      JOIN documents d ON d.id = c.document_id AND d.current_version_id = c.version_id AND d.user_id = $1
      JOIN document_versions v ON v.id = c.version_id
      WHERE c.user_id = $1 ${docFilter}`;
    const cols = `c.id::text AS id, c.document_id, d.title, c.page, c.content, v.version_no`;
    // Match ANY meaningful word, ranked by how many match and how close together.
    // Requiring every word fails on phrasing: "How much is Pro?" needs "much" in the text.
    const anyWord = `replace(plainto_tsquery('english', $2)::text, ' & ', ' | ')::tsquery`;

    const search = async (query: string) => {
      const embedding = await ai.embedQuery(query);
      const [semantic, keyword] = await Promise.all([
        db.query<ChunkRow>(
          `SELECT ${cols}, 1 - (c.embedding <=> $2::vector) AS sim ${base}
           ORDER BY c.embedding <=> $2::vector LIMIT ${CANDIDATES}`,
          params(toVectorLiteral(embedding)),
        ),
        // Exact terms (IDs, names, numbers in tables) that embeddings tend to blur.
        db.query<ChunkRow>(
          `SELECT ${cols} ${base} AND c.tsv @@ ${anyWord}
           ORDER BY ts_rank_cd(c.tsv, ${anyWord}) DESC LIMIT ${CANDIDATES}`,
          params(query),
        ),
      ]);
      // Weak semantic matches are not evidence; only keyword hits can rescue them.
      return [semantic.filter((r) => (r.sim ?? 0) >= config.MIN_SIMILARITY), keyword];
    };

    const lists = (await Promise.all(queries.map(search))).flat();

    // Reciprocal rank fusion across every query's semantic and keyword results.
    const scores = new Map<string, { row: ChunkRow; score: number }>();
    for (const rows of lists) {
      rows.forEach((row, rank) => {
        const entry = scores.get(row.id) ?? { row, score: 0 };
        entry.score += 1 / (RRF_K + rank + 1);
        scores.set(row.id, entry);
      });
    }

    return [...scores.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, CONTEXT_CHUNKS)
      .map((e) => e.row);
  }

  async function ask(input: {
    userId: string;
    question: string;
    history?: Turn[];
    documentIds?: string[];
  }): Promise<ChatAnswer> {
    const history = (input.history ?? []).slice(-3);
    // Search with the question alone, and (for follow-ups like "and in 2023?") with the
    // previous question as context. Only the combined search would let an unrelated
    // previous topic crowd out the passage the new question is about.
    const previous = history.at(-1)?.question;
    const queries = previous ? [input.question, `${previous}\n${input.question}`] : [input.question];

    const rows = await retrieve(input.userId, queries, input.documentIds);
    if (!rows.length) return { status: "not_found", answer: NOT_FOUND_MESSAGE, citations: [] };

    const sources: Source[] = rows.map((r, i) => ({
      n: i + 1,
      documentTitle: r.title,
      page: r.page,
      text: r.content,
    }));

    const raw = await ai.answer({ question: input.question, history, sources });
    return verify(raw, rows);
  }

  return { ask, retrieve };
}

/**
 * The model's citations are claims, not facts. Keep a citation only if it names a
 * passage we actually sent and its quote really appears in that passage. An answer
 * with no surviving citation is not shown as an answer.
 */
export function verify(
  raw: { status: string; answer: string; citations: { source: number; quote: string }[] },
  rows: ChunkRow[],
): ChatAnswer {
  if (raw.status !== "answered") {
    return { status: "not_found", answer: raw.answer.trim() || NOT_FOUND_MESSAGE, citations: [] };
  }

  const byN = new Map<number, Citation>();
  for (const c of raw.citations) {
    const row = rows[c.source - 1];
    if (!row || byN.has(c.source)) continue;
    if (!quoteAppearsIn(c.quote, row.content)) continue;
    byN.set(c.source, {
      n: c.source,
      documentId: row.document_id,
      documentTitle: row.title,
      version: row.version_no,
      page: row.page,
      quote: c.quote.trim(),
      passage: row.content,
    });
  }

  if (!byN.size) {
    return {
      status: "not_found",
      answer: "I found passages that might be related, but I couldn't verify an answer against them, so I won't guess.",
      citations: [],
    };
  }

  // Drop [n] markers that point at citations we rejected.
  const answer = raw.answer.replace(/\[(\d+)\]/g, (m, n) => (byN.has(Number(n)) ? m : "")).replace(/ +([.,;:])/g, "$1");
  return { status: "answered", answer: answer.trim(), citations: [...byN.values()].sort((a, b) => a.n - b.n) };
}

function normalizeText(s: string) {
  return s
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[–—]/g, "-")
    .replace(/\s*\|\s*/g, " ")
    .replace(/[^\p{L}\p{N}%$.,'"-]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function quoteAppearsIn(quote: string, passage: string): boolean {
  const p = normalizeText(passage);
  // A quote shortened with "..." must match piece by piece.
  const parts = quote
    .split(/\.\.\.|…/)
    .map((part) => normalizeText(part).replace(/^\.+|\.+$/g, "").trim())
    .filter(Boolean);
  if (!parts.length || parts.join("").length < 3) return false;
  return parts.every((part) => p.includes(part));
}
