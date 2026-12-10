// Local / long-running server entry point.
import { resolve } from "node:path";
import { config as loadEnv } from "dotenv";
import { bootstrap } from "./bootstrap.ts";

loadEnv({ path: resolve(import.meta.dirname, "../../.env") });

let started;
try {
  // One long-running process: anything still "processing" at startup was interrupted.
  started = await bootstrap({ staleIngestionMinutes: 0 });
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
const { app, db, config } = started;

const server = app.listen(config.PORT, () => {
  console.log(`API listening on http://localhost:${config.PORT}`);
});

const shutdown = () => {
  server.close();
  void db.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
