import request from "supertest";
import { createHash } from "node:crypto";
import type { AiProvider, ModelAnswer, Source } from "../src/ai/types.ts";
import { createApp } from "../src/app.ts";
import { EMBEDDING_DIM, loadConfig } from "../src/config.ts";
import { createPgliteDb } from "../src/db/pglite.ts";

/**
 * Deterministic stand-in for Gemini: bag-of-words embeddings (so similar wording =
 * similar vectors) and an "answer" that quotes the top passage. Tests can override
 * answer() to simulate a misbehaving model.
 */
export function fakeAi(overrides: Partial<AiProvider> = {}): AiProvider & { lastSources: Source[] } {
  const embed = (text: string) => {
    const v = new Array(EMBEDDING_DIM).fill(0);
    for (const word of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
      const h = createHash("md5").update(word).digest();
      v[h.readUInt32LE(0) % EMBEDDING_DIM] += 1;
    }
    const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
    return v.map((x) => x / norm);
  };
  const state = {
    lastSources: [] as Source[],
    embedDocuments: async (texts: string[]) => texts.map(embed),
    embedQuery: async (text: string) => embed(text),
    async answer({ sources }: { sources: Source[] }): Promise<ModelAnswer> {
      state.lastSources = sources;
      const top = sources[0]!;
      return { status: "answered", answer: `From the document: ${top.text.slice(0, 60)} [1]`, citations: [{ source: 1, quote: top.text.slice(0, 40) }] };
    },
    ...overrides,
  };
  return state;
}

export async function setup(ai: AiProvider = fakeAi(), env: Record<string, string> = {}) {
  const db = await createPgliteDb(); // in-memory
  const config = loadConfig({ NODE_ENV: "test", MIN_SIMILARITY: "0.1", ...env });
  const { app, documents } = createApp({ db, ai, config });

  async function user(email = `u${Math.random().toString(36).slice(2)}@test.dev`) {
    const agent = request.agent(app);
    await agent.post("/api/auth/signup").send({ email, password: "correct horse battery" }).expect(201);
    return agent;
  }

  return { app, db, documents, user, ai };
}

/** Builds a small valid PDF; each page is a list of text runs at (x, y) in points. */
export function makePdf(pages: { x: number; y: number; text: string }[][]): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body) && objects.length;
  const font = add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");
  const pagesId = objects.length + 1;
  objects.push(""); // placeholder for the Pages object
  const kids: number[] = [];
  for (const runs of pages) {
    const stream = runs
      .map((r) => `BT /F1 10 Tf ${r.x} ${r.y} Td (${r.text.replace(/[()\\]/g, "\\$&")}) Tj ET`)
      .join("\n");
    const content = add(`<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(" ")}] /Count ${kids.length} >>`;
  const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("");
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalog} 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, "latin1");
}
