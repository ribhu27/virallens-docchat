import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { createGeminiProvider } from "./ai/gemini.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createPgliteDb, createPostgresDb } from "./db/index.ts";

loadEnv({ path: resolve(import.meta.dirname, "../../.env") });
const config = loadConfig();

if (!config.GEMINI_API_KEY) {
  console.error("GEMINI_API_KEY is not set. Copy .env.example to .env and add your key.");
  process.exit(1);
}

let db;
if (config.DATABASE_URL) {
  db = await createPostgresDb(config.DATABASE_URL);
  console.log("Database: Postgres (DATABASE_URL)");
} else {
  const dir = resolve(import.meta.dirname, "..", config.PGLITE_DATA_DIR);
  mkdirSync(dir, { recursive: true });
  db = await createPgliteDb(dir);
  console.log(`Database: embedded PGlite at ${dir}`);
}

const ai = createGeminiProvider({
  apiKey: config.GEMINI_API_KEY,
  chatModels: config.GEMINI_CHAT_MODELS,
  embedModel: config.GEMINI_EMBED_MODEL,
});

const { app } = createApp({ db, ai, config });
const server = app.listen(config.PORT, () => {
  console.log(`API listening on http://localhost:${config.PORT}`);
});

const shutdown = () => {
  server.close();
  void db.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
