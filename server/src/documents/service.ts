import { createHash } from "node:crypto";
import type { AiProvider } from "../ai/types.ts";
import type { Config } from "../config.ts";
import { toVectorLiteral, type Db } from "../db/index.ts";
import { chunkPages } from "../ingest/chunk.ts";
import { UserFacingError, detectKind, parseFile } from "../ingest/parse.ts";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export interface UploadInput {
  userId: string;
  filename: string;
  buffer: Buffer;
  /** Upload as a new version of this document instead of matching by file name. */
  replaceDocumentId?: string;
}

export interface DocumentSummary {
  id: string;
  title: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  version: number | null;
  pageCount: number | null;
  updatedAt: string;
  /** A newer version is being processed while the current one keeps answering. */
  pendingVersion: number | null;
}

export function createDocumentService(
  db: Db,
  ai: AiProvider,
  config: Config,
  /** Keeps background work alive after the response is sent (serverless hosts stop otherwise). */
  background: (job: Promise<unknown>) => void = () => {},
) {
  /** Tracks in-flight ingestions so tests (and shutdown) can wait for them. */
  const jobs = new Set<Promise<void>>();

  async function upload(input: UploadInput) {
    const kind = detectKind(input.buffer, input.filename);
    const sha256 = createHash("sha256").update(input.buffer).digest("hex");
    const title = input.filename.trim().slice(0, 200) || "Untitled";

    const { documentId, versionId, versionNo } = await db.transaction(async (tx) => {
      let doc: { id: string; current_sha: string | null } | undefined;
      if (input.replaceDocumentId) {
        [doc] = await tx.query<{ id: string; current_sha: string | null }>(
          `SELECT d.id, v.sha256 AS current_sha FROM documents d
           LEFT JOIN document_versions v ON v.id = d.current_version_id
           WHERE d.id = $1 AND d.user_id = $2 FOR UPDATE OF d`,
          [input.replaceDocumentId, input.userId],
        );
        if (!doc) throw new HttpError(404, "Document not found.");
      } else {
        // Same file name as an existing document = a new version of it.
        [doc] = await tx.query<{ id: string; current_sha: string | null }>(
          `SELECT d.id, v.sha256 AS current_sha FROM documents d
           LEFT JOIN document_versions v ON v.id = d.current_version_id
           WHERE d.user_id = $1 AND d.title = $2 FOR UPDATE OF d`,
          [input.userId, title],
        );
      }

      if (doc?.current_sha === sha256) {
        throw new HttpError(409, "This file is identical to the current version of the document.");
      }

      if (!doc) {
        const [{ count }] = (await tx.query<{ count: number }>(
          `SELECT count(*)::int AS count FROM documents WHERE user_id = $1`,
          [input.userId],
        )) as [{ count: number }];
        if (count >= config.MAX_DOCUMENTS_PER_USER) {
          throw new HttpError(400, `You can have at most ${config.MAX_DOCUMENTS_PER_USER} documents.`);
        }
        [doc] = await tx.query<{ id: string; current_sha: null }>(
          `INSERT INTO documents (user_id, title) VALUES ($1, $2) RETURNING id, NULL AS current_sha`,
          [input.userId, title],
        );
      }

      const [{ next }] = (await tx.query<{ next: number }>(
        `SELECT coalesce(max(version_no), 0) + 1 AS next FROM document_versions WHERE document_id = $1`,
        [doc!.id],
      )) as [{ next: number }];

      const [version] = await tx.query<{ id: string }>(
        `INSERT INTO document_versions (document_id, user_id, version_no, filename, mime_type, size_bytes, sha256, status)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'processing') RETURNING id`,
        [doc!.id, input.userId, next, input.filename, kind === "pdf" ? "application/pdf" : "text/plain", input.buffer.length, sha256],
      );
      await tx.query(`UPDATE documents SET updated_at = now() WHERE id = $1`, [doc!.id]);
      return { documentId: doc!.id, versionId: version!.id, versionNo: next };
    });

    // Ingest in the background; the raw file only lives in memory until this finishes.
    const job = ingest(input.userId, documentId, versionId, title, input.buffer, kind).finally(() => jobs.delete(job));
    jobs.add(job);
    background(job);

    return { documentId, versionId, version: versionNo };
  }

  async function ingest(
    userId: string,
    documentId: string,
    versionId: string,
    title: string,
    buffer: Buffer,
    kind: "pdf" | "text",
  ) {
    try {
      const pages = await parseFile(buffer, kind, config.MAX_PAGES_PER_DOCUMENT);
      const chunks = chunkPages(pages);
      if (!chunks.length) throw new UserFacingError("No text was found in this file.");

      // The title and page go into the embedded text so a chunk is findable by its context.
      const embeddings = await ai.embedDocuments(
        chunks.map((c) => `${title}${c.page ? ` (page ${c.page})` : ""}\n${c.content}`),
      );

      await db.transaction(async (tx) => {
        // Stop if the document or this version was deleted while we were working.
        const [live] = await tx.query(
          `SELECT 1 FROM document_versions WHERE id = $1 AND user_id = $2 AND status = 'processing' FOR UPDATE`,
          [versionId, userId],
        );
        if (!live) return;

        for (let i = 0; i < chunks.length; i++) {
          await tx.query(
            `INSERT INTO chunks (user_id, document_id, version_id, page, chunk_index, content, embedding)
             VALUES ($1, $2, $3, $4, $5, $6, $7::vector)`,
            [userId, documentId, versionId, chunks[i]!.page, i, chunks[i]!.content, toVectorLiteral(embeddings[i]!)],
          );
        }

        await tx.query(
          `UPDATE document_versions SET status = 'ready', page_count = $2, chunk_count = $3 WHERE id = $1`,
          [versionId, kind === "pdf" ? pages.length : null, chunks.length],
        );

        // Promote only if no newer version already finished (uploads can finish out of order).
        const [promoted] = await tx.query(
          `UPDATE documents d SET current_version_id = $2, updated_at = now()
           WHERE d.id = $1 AND (
             d.current_version_id IS NULL OR
             (SELECT version_no FROM document_versions WHERE id = d.current_version_id) <
             (SELECT version_no FROM document_versions WHERE id = $2)
           ) RETURNING d.id`,
          [documentId, versionId],
        );

        // Older versions stop answering immediately: their chunks are deleted in the same
        // transaction that makes the new version current.
        const stale = promoted ? `version_no < (SELECT version_no FROM document_versions WHERE id = $2)` : `id = $2`;
        await tx.query(`DELETE FROM chunks WHERE document_id = $1 AND version_id IN (SELECT id FROM document_versions WHERE document_id = $1 AND ${stale})`, [documentId, versionId]);
        await tx.query(
          `UPDATE document_versions SET status = 'superseded' WHERE document_id = $1 AND status = 'ready' AND ${stale}`,
          [documentId, versionId],
        );
      });
    } catch (err) {
      const message =
        err instanceof UserFacingError ? err.message : "Processing failed. Please try uploading the file again.";
      if (!(err instanceof UserFacingError)) console.error("ingest failed", versionId, err);
      await db
        .query(`UPDATE document_versions SET status = 'failed', error = $2 WHERE id = $1 AND status = 'processing'`, [
          versionId,
          message,
        ])
        .catch(() => {});
    }
  }

  async function list(userId: string): Promise<DocumentSummary[]> {
    const rows = await db.query<{
      id: string;
      title: string;
      updated_at: Date;
      cur_version: number | null;
      cur_pages: number | null;
      latest_status: string;
      latest_version: number;
      latest_error: string | null;
    }>(
      `SELECT d.id, d.title, d.updated_at,
              cur.version_no AS cur_version, cur.page_count AS cur_pages,
              latest.status AS latest_status, latest.version_no AS latest_version, latest.error AS latest_error
       FROM documents d
       LEFT JOIN document_versions cur ON cur.id = d.current_version_id
       JOIN LATERAL (
         SELECT status, version_no, error FROM document_versions
         WHERE document_id = d.id ORDER BY version_no DESC LIMIT 1
       ) latest ON true
       WHERE d.user_id = $1
       ORDER BY d.updated_at DESC`,
      [userId],
    );

    return rows.map((r) => {
      const latestIsCurrent = r.cur_version === r.latest_version;
      let status: DocumentSummary["status"];
      let error: string | null = null;
      if (r.cur_version !== null) status = "ready";
      else if (r.latest_status === "failed") status = "failed";
      else status = "processing";
      if (!latestIsCurrent && r.latest_status === "failed") error = `Version ${r.latest_version} failed: ${r.latest_error}`;
      else if (r.cur_version === null && r.latest_status === "failed") error = r.latest_error;
      return {
        id: r.id,
        title: r.title,
        status,
        error,
        version: r.cur_version,
        pageCount: r.cur_pages,
        updatedAt: new Date(r.updated_at).toISOString(),
        pendingVersion: !latestIsCurrent && r.latest_status === "processing" ? r.latest_version : null,
      };
    });
  }

  /** Hard delete: the document, every version and every chunk go in one statement (FK cascade). */
  async function remove(userId: string, documentId: string) {
    const rows = await db.query(`DELETE FROM documents WHERE id = $1 AND user_id = $2 RETURNING id`, [
      documentId,
      userId,
    ]);
    if (!rows.length) throw new HttpError(404, "Document not found.");
  }

  return {
    upload,
    list,
    remove,
    /** Resolves when all background ingestion has finished. */
    idle: async () => {
      while (jobs.size) await Promise.allSettled([...jobs]);
    },
  };
}

export type DocumentService = ReturnType<typeof createDocumentService>;
