import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { createGeminiProvider } from "./ai/gemini.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createPostgresDb, failStaleIngestions, type Db } from "./db/index.ts";

/** Builds the app from the environment: config, database, AI provider. Shared by every entry point. */
export async function bootstrap(opts: {
  background?: (job: Promise<unknown>) => void;
  /** How long a version may sit in "processing" before it counts as interrupted. */
  staleIngestionMinutes: number;
}) {
  const config = loadConfig();
  if (!config.GEMINI_API_KEY) {
    throw new Error("GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.");
  }

  let db: Db;
  if (config.DATABASE_URL) {
    db = await createPostgresDb(config.DATABASE_URL);
    console.log("Database: Postgres (DATABASE_URL)");
  } else if (process.env.VERCEL) {
    throw new Error("DATABASE_URL is not set. Vercel Functions have no lasting disk, so a Postgres database is required.");
  } else {
    // Loaded only when needed, so hosted deployments never start the embedded database.
    const { createPgliteDb } = await import("./db/pglite.ts");
    const dir = resolve(import.meta.dirname, "..", config.PGLITE_DATA_DIR);
    mkdirSync(dir, { recursive: true });
    db = await createPgliteDb(dir);
    console.log(`Database: embedded PGlite at ${dir}`);
  }
  await failStaleIngestions(db, opts.staleIngestionMinutes);

  const ai = createGeminiProvider({
    apiKey: config.GEMINI_API_KEY,
    chatModels: config.GEMINI_CHAT_MODELS,
    embedModel: config.GEMINI_EMBED_MODEL,
  });

  const { app } = createApp({ db, ai, config, background: opts.background });
  return { app, db, config };
}
