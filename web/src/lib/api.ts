export interface DocumentSummary {
  id: string;
  title: string;
  status: "processing" | "ready" | "failed";
  error: string | null;
  version: number | null;
  pageCount: number | null;
  updatedAt: string;
  pendingVersion: number | null;
}

export interface Citation {
  n: number;
  documentId: string;
  documentTitle: string;
  version: number;
  page: number | null;
  quote: string;
  passage: string;
}

export interface ChatAnswer {
  status: "answered" | "not_found";
  answer: string;
  citations: Citation[];
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = init.body instanceof FormData ? undefined : { "Content-Type": "application/json" };
  const res = await fetch(`/api${path}`, { credentials: "same-origin", headers, ...init });
  if (res.status === 204) return undefined as T;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body.error ?? "Something went wrong.");
  return body as T;
}

interface UploadConfig {
  directUpload: boolean;
  maxUploadMb: number;
}
let uploadConfig: Promise<UploadConfig> | undefined;

type UploadResult = { documentId: string; version: number };

/**
 * Hosted deployments cap request bodies at a few MB, so there the file goes straight from the
 * browser to private blob storage under the user's own folder, and the API ingests it from there
 * (and deletes it). Locally, files are posted to the API directly.
 */
async function uploadFile(file: File, replaceDocumentId?: string): Promise<UploadResult> {
  const config = await (uploadConfig ??= call<UploadConfig>("/config").catch((err) => {
    uploadConfig = undefined;
    throw err;
  }));
  if (file.size > config.maxUploadMb * 1024 * 1024) {
    throw new ApiError(413, `${file.name} is larger than ${config.maxUploadMb} MB.`);
  }

  if (!config.directUpload) {
    const form = new FormData();
    if (replaceDocumentId) form.append("replaceDocumentId", replaceDocumentId);
    form.append("file", file);
    return call<UploadResult>("/documents", { method: "POST", body: form });
  }

  const { id } = await api.me();
  const { upload } = await import("@vercel/blob/client");
  const safeName = file.name.replace(/[^\w.-]+/g, "_").slice(-100) || "file";
  let pathname: string;
  try {
    ({ pathname } = await upload(`uploads/${id}/${safeName}`, file, {
      access: "private",
      handleUploadUrl: "/api/uploads/token",
      multipart: file.size > 8 * 1024 * 1024,
    }));
  } catch (err) {
    throw new ApiError(400, `Upload failed: ${(err as Error).message}`);
  }
  return call<UploadResult>("/documents/from-upload", {
    method: "POST",
    body: JSON.stringify({ pathname, filename: file.name, replaceDocumentId }),
  });
}

export const api = {
  me: () => call<{ email: string; id: string }>("/auth/me"),
  signup: (email: string, password: string) =>
    call<{ email: string }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    call<{ email: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => call<void>("/auth/logout", { method: "POST" }),
  deleteAccount: () => call<void>("/auth/account", { method: "DELETE" }),

  listDocuments: () => call<{ documents: DocumentSummary[] }>("/documents").then((r) => r.documents),
  upload: uploadFile,
  deleteDocument: (id: string) => call<void>(`/documents/${id}`, { method: "DELETE" }),

  ask: (question: string, history: { question: string; answer: string }[], documentIds?: string[]) =>
    call<ChatAnswer>("/chat", { method: "POST", body: JSON.stringify({ question, history, documentIds }) }),
};
