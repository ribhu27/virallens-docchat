import { del, get } from "@vercel/blob";
import { handleUpload, type HandleUploadBody } from "@vercel/blob/client";
import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import helmet from "helmet";
import multer from "multer";
import { z } from "zod";
import type { AiProvider } from "./ai/types.ts";
import { createAuthService } from "./auth/service.ts";
import { createChatService } from "./chat/service.ts";
import type { Config } from "./config.ts";
import type { Db } from "./db/index.ts";
import { HttpError, createDocumentService } from "./documents/service.ts";
import { UserFacingError } from "./ingest/parse.ts";

const COOKIE = "sid";

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

const credentials = z.object({
  email: z
    .string()
    .trim()
    .toLowerCase()
    .pipe(z.email({ error: "Enter a valid email address." })),
  password: z.string().min(8, { error: "Password must be at least 8 characters." }).max(200),
});

const uuid = z.uuid({ error: "Invalid id." });

const askBody = z.object({
  question: z.string().trim().min(1, { error: "Ask a question." }).max(2000),
  history: z
    .array(z.object({ question: z.string().max(2000), answer: z.string().max(8000) }))
    .max(10)
    .optional(),
  documentIds: z.array(uuid).max(50).optional(),
});

const fromUploadBody = z.object({
  pathname: z.string().min(1).max(1024),
  filename: z.string().min(1).max(300),
  replaceDocumentId: uuid.optional(),
});

export function createApp(deps: {
  db: Db;
  ai: AiProvider;
  config: Config;
  /** Keeps background ingestion alive after the response (needed on serverless hosts). */
  background?: (job: Promise<unknown>) => void;
}) {
  const { db, ai, config } = deps;
  const auth = createAuthService(db);
  const documents = createDocumentService(db, ai, config, deps.background);
  const chat = createChatService(db, ai, config);
  const isProd = config.NODE_ENV === "production";
  const isTest = config.NODE_ENV === "test";

  const app = express();
  app.set("trust proxy", 1);
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());

  // Cookies are SameSite=Lax; additionally refuse state-changing requests from other sites.
  app.use((req, _res, next) => {
    const origin = req.get("origin");
    if (req.method !== "GET" && origin && origin !== config.WEB_ORIGIN && !isSameHost(origin, req.get("host"))) {
      return next(new HttpError(403, "Cross-site request refused."));
    }
    next();
  });

  const limiter = (windowMs: number, limit: number, key?: (req: Request) => string) =>
    isTest
      ? (_req: Request, _res: Response, next: NextFunction) => next()
      : rateLimit({
          windowMs,
          limit,
          standardHeaders: "draft-8",
          legacyHeaders: false,
          ...(key ? { keyGenerator: key } : {}),
          handler: (_req, res) => res.status(429).json({ error: "Too many requests. Please wait a moment." }),
        });

  const setSession = (res: Response, session: { token: string; expires: Date }) =>
    res.cookie(COOKIE, session.token, {
      httpOnly: true,
      sameSite: "lax",
      secure: isProd,
      expires: session.expires,
      path: "/",
    });

  const requireUser = async (req: Request, _res: Response, next: NextFunction) => {
    const user = await auth.userForToken(req.cookies?.[COOKIE]);
    if (!user) return next(new HttpError(401, "Please log in."));
    req.user = user;
    next();
  };

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  });

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true });
  });

  // Tells the web app how to upload: straight to blob storage when it's configured.
  app.get("/api/config", (_req, res) => {
    res.json({ directUpload: !!config.BLOB_READ_WRITE_TOKEN, maxUploadMb: config.MAX_UPLOAD_MB });
  });

  // ---- Auth ----
  const authLimit = limiter(15 * 60_000, 20, (req) => `auth:${String(req.body?.email ?? "").toLowerCase()}`);

  app.post("/api/auth/signup", authLimit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const { session } = await auth.signup(email, password);
    setSession(res, session);
    res.status(201).json({ email });
  });

  app.post("/api/auth/login", authLimit, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const { session } = await auth.login(email, password);
    setSession(res, session);
    res.json({ email });
  });

  app.post("/api/auth/logout", async (req, res) => {
    await auth.logout(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, { path: "/" });
    res.status(204).end();
  });

  app.get("/api/auth/me", requireUser, (req, res) => {
    res.json({ email: req.user!.email, id: req.user!.id });
  });

  app.delete("/api/auth/account", requireUser, async (req, res) => {
    await auth.deleteAccount(req.user!.id);
    res.clearCookie(COOKIE, { path: "/" });
    res.status(204).end();
  });

  // ---- Documents ----
  app.get("/api/documents", requireUser, async (req, res) => {
    res.json({ documents: await documents.list(req.user!.id) });
  });

  app.post(
    "/api/documents",
    requireUser,
    limiter(60 * 60_000, 60, (req) => `upload:${req.user!.id}`),
    upload.single("file"),
    async (req, res) => {
      if (!req.file) throw new HttpError(400, "Choose a file to upload.");
      const replace = req.body?.replaceDocumentId ? uuid.parse(req.body.replaceDocumentId) : undefined;
      const result = await documents.upload({
        userId: req.user!.id,
        // multer decodes the name as latin1; browsers send UTF-8.
        filename: sanitizeFilename(Buffer.from(req.file.originalname, "latin1").toString("utf8")),
        buffer: req.file.buffer,
        replaceDocumentId: replace,
      });
      res.status(202).json(result);
    },
  );

  // ---- Direct uploads (Vercel Blob) ----
  // Hosts like Vercel cap request bodies at ~4.5 MB, so large files go from the browser straight
  // to private blob storage. Each user may only write under their own prefix; the API then reads
  // the file once, deletes it from storage, and ingests it exactly like a regular upload.
  const ownsUploadPath = (userId: string, pathname: string) =>
    pathname.startsWith(`uploads/${userId}/`) && !/(^|\/)\.\.?(\/|$)|\\|\/\//.test(pathname);
  const requireDirectUpload = (_req: Request, _res: Response, next: NextFunction) =>
    next(config.BLOB_READ_WRITE_TOKEN ? undefined : new HttpError(404, "Not found."));

  app.post(
    "/api/uploads/token",
    requireDirectUpload,
    requireUser,
    limiter(60 * 60_000, 60, (req) => `upload:${req.user!.id}`),
    async (req, res) => {
      const result = await handleUpload({
        body: req.body as HandleUploadBody,
        request: req,
        token: config.BLOB_READ_WRITE_TOKEN,
        onBeforeGenerateToken: async (pathname) => {
          if (!ownsUploadPath(req.user!.id, pathname)) throw new HttpError(403, "Upload refused.");
          return {
            maximumSizeInBytes: config.MAX_UPLOAD_MB * 1024 * 1024,
            addRandomSuffix: true,
            validUntil: Date.now() + 10 * 60_000,
          };
        },
      });
      res.json(result);
    },
  );

  app.post("/api/documents/from-upload", requireDirectUpload, requireUser, async (req, res) => {
    const body = fromUploadBody.parse(req.body);
    if (!ownsUploadPath(req.user!.id, body.pathname)) throw new HttpError(403, "Upload refused.");
    let buffer: Buffer;
    try {
      const blob = await get(body.pathname, { access: "private", token: config.BLOB_READ_WRITE_TOKEN });
      if (!blob || blob.statusCode !== 200) throw new HttpError(400, "Upload not found. Please try again.");
      buffer = await readCapped(blob.stream, config.MAX_UPLOAD_MB * 1024 * 1024);
    } finally {
      // The original file is never kept: delete it whether or not reading worked.
      await del(body.pathname, { token: config.BLOB_READ_WRITE_TOKEN }).catch((err) =>
        console.error("Failed to delete uploaded blob:", err),
      );
    }
    const result = await documents.upload({
      userId: req.user!.id,
      filename: sanitizeFilename(body.filename),
      buffer,
      replaceDocumentId: body.replaceDocumentId,
    });
    res.status(202).json(result);
  });

  app.delete("/api/documents/:id", requireUser, async (req, res) => {
    await documents.remove(req.user!.id, uuid.parse(req.params.id));
    res.status(204).end();
  });

  // ---- Chat ----
  app.post(
    "/api/chat",
    requireUser,
    limiter(60_000, 20, (req) => `chat:${req.user!.id}`),
    async (req, res) => {
      const body = askBody.parse(req.body);
      res.json(await chat.ask({ userId: req.user!.id, ...body }));
    },
  );

  app.use("/api", (_req, _res, next) => next(new HttpError(404, "Not found.")));

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ error: err.message });
    if (err instanceof UserFacingError) return res.status(400).json({ error: err.message });
    if (err instanceof z.ZodError) return res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request." });
    if (err instanceof multer.MulterError) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? `Files can be at most ${config.MAX_UPLOAD_MB} MB.` : "Upload failed.";
      return res.status(err.code === "LIMIT_FILE_SIZE" ? 413 : 400).json({ error: msg });
    }
    if ((err as { type?: string }).type === "entity.parse.failed") {
      return res.status(400).json({ error: "Invalid JSON." });
    }
    const status = (err as { status?: number }).status;
    if (status === 429 || (status !== undefined && status >= 500)) return res.status(503).json({ error: "The AI service is busy. Please try again shortly." });
    console.error(err);
    res.status(500).json({ error: "Something went wrong. Please try again." });
  });

  return { app, documents };
}

async function readCapped(stream: ReadableStream<Uint8Array>, maxBytes: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of stream) {
    size += part.length;
    if (size > maxBytes) throw new HttpError(413, "File is too large.");
    parts.push(part);
  }
  return Buffer.concat(parts);
}

function sanitizeFilename(name: string) {
  return name.replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f]/g, "").trim() || "Untitled";
}

function isSameHost(origin: string, host: string | undefined) {
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}
