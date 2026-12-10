import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().default(4000),
  // Real Postgres (with pgvector) when set; otherwise an embedded PGlite database on disk.
  DATABASE_URL: z.string().optional(),
  PGLITE_DATA_DIR: z.string().default("./.data/pglite"),
  GEMINI_API_KEY: z.string().optional(),
  // Comma-separated, tried in order: the next model is used when one is overloaded or times out.
  GEMINI_CHAT_MODELS: z
    .string()
    .default("gemini-3.5-flash,gemini-3.6-flash,gemini-3.5-flash-lite")
    .transform((s) => s.split(",").map((m) => m.trim()).filter(Boolean)),
  GEMINI_EMBED_MODEL: z.string().default("gemini-embedding-001"),
  // Origin of the web app, for CORS-free same-origin setups this is only used to build absolute links.
  // On Vercel, the production URL is provided by the platform.
  WEB_ORIGIN: z
    .string()
    .default(
      process.env.VERCEL_PROJECT_PRODUCTION_URL
        ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`
        : "http://localhost:3000",
    ),
  // Vercel Blob store token. When set, the browser uploads files straight to private blob
  // storage (no request-size limit), and the API reads and immediately deletes them.
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  MAX_UPLOAD_MB: z.coerce.number().default(25),
  MAX_DOCUMENTS_PER_USER: z.coerce.number().default(50),
  MAX_PAGES_PER_DOCUMENT: z.coerce.number().default(500),
  // Below this cosine similarity, a chunk is not considered evidence at all.
  MIN_SIMILARITY: z.coerce.number().default(0.62),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return schema.parse(env);
}

export const EMBEDDING_DIM = 768;
