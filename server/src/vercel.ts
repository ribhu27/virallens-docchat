// Vercel Function entry point. The app is built once per instance and reused across requests.
import type { IncomingMessage, ServerResponse } from "node:http";
import { waitUntil } from "@vercel/functions";
import { bootstrap } from "./bootstrap.ts";

let ready: ReturnType<typeof bootstrap> | undefined;

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  // Other instances may still be ingesting, so only versions stuck well past the
  // function time limit (5 minutes) count as interrupted.
  ready ??= bootstrap({ background: waitUntil, staleIngestionMinutes: 10 }).catch((err) => {
    ready = undefined; // retry on the next request instead of failing forever
    throw err;
  });
  const { app } = await ready;
  app(req as never, res as never);
}
