import { GoogleGenAI } from "@google/genai";
import { z } from "zod";
import { EMBEDDING_DIM } from "../config.ts";
import { ANSWER_JSON_SCHEMA, SYSTEM_PROMPT, buildUserPrompt } from "./prompt.ts";
import type { AiProvider, ModelAnswer } from "./types.ts";

const EMBED_BATCH = 100;
// A person is waiting on chat; a stuck request must fail over, not hang.
const CHAT_TIMEOUT_MS = 30_000;
const EMBED_TIMEOUT_MS = 60_000;

const answerSchema = z.object({
  status: z.enum(["answered", "not_found"]),
  answer: z.string(),
  citations: z.array(z.object({ source: z.number().int(), quote: z.string() })),
});

export function createGeminiProvider(opts: {
  apiKey: string;
  /** Tried in order; a model that is overloaded or times out falls through to the next. */
  chatModels: string[];
  embedModel: string;
}): AiProvider {
  const ai = new GoogleGenAI({ apiKey: opts.apiKey });

  async function embed(texts: string[], taskType: "RETRIEVAL_DOCUMENT" | "RETRIEVAL_QUERY") {
    const out: number[][] = [];
    for (let i = 0; i < texts.length; i += EMBED_BATCH) {
      const batch = texts.slice(i, i + EMBED_BATCH);
      const res = await withRetry(() =>
        ai.models.embedContent({
          model: opts.embedModel,
          contents: batch,
          config: { taskType, outputDimensionality: EMBEDDING_DIM, httpOptions: { timeout: EMBED_TIMEOUT_MS } },
        }),
      );
      const vectors = res.embeddings?.map((e) => e.values ?? []) ?? [];
      if (vectors.length !== batch.length || vectors.some((v) => v.length !== EMBEDDING_DIM)) {
        throw new Error(`Embedding service returned ${vectors.length} vectors for ${batch.length} inputs`);
      }
      out.push(...vectors.map(normalize));
    }
    return out;
  }

  return {
    embedDocuments: (texts) => embed(texts, "RETRIEVAL_DOCUMENT"),
    async embedQuery(text) {
      const [v] = await embed([text], "RETRIEVAL_QUERY");
      return v!;
    },
    async answer({ question, history, sources }): Promise<ModelAnswer> {
      const contents = [{ role: "user", parts: [{ text: buildUserPrompt(question, history, sources) }] }];
      let lastError: unknown;
      for (const model of opts.chatModels) {
        try {
          const res = await ai.models.generateContent({
            model,
            contents,
            config: {
              systemInstruction: SYSTEM_PROMPT,
              responseMimeType: "application/json",
              responseJsonSchema: ANSWER_JSON_SCHEMA,
              temperature: 0,
              httpOptions: { timeout: CHAT_TIMEOUT_MS },
            },
          });
          return answerSchema.parse(JSON.parse(res.text ?? ""));
        } catch (err) {
          lastError = err;
          if (!isTransient(err) && !(err instanceof SyntaxError) && !(err instanceof z.ZodError)) throw err;
          console.warn(`chat model ${model} failed (${describe(err)}); trying the next one`);
        }
      }
      throw Object.assign(new Error("All chat models are unavailable right now."), { status: 503, cause: lastError });
    },
  };
}

// Truncated (768-dim) embeddings are not unit length; cosine distance needs consistent norms.
function normalize(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / norm);
}

function isTransient(err: unknown) {
  const status = (err as { status?: number }).status;
  if (status === 429 || (status !== undefined && status >= 500)) return true;
  // Client-side timeout from httpOptions.timeout.
  const name = (err as { name?: string }).name;
  return name === "AbortError" || name === "TimeoutError" || /timed? ?out|aborted/i.test(String((err as Error).message));
}

function describe(err: unknown) {
  return (err as { status?: number }).status ?? (err as Error).name ?? "error";
}

/** Retries rate limits, overload and timeouts with exponential backoff (background work only). */
async function withRetry<T>(fn: () => Promise<T>, attempts = 5): Promise<T> {
  let delay = 1000;
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      if (!isTransient(err) || i >= attempts - 1) throw err;
      await new Promise((r) => setTimeout(r, delay + Math.random() * 250));
      delay *= 2;
    }
  }
}
