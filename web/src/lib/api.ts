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

export const api = {
  me: () => call<{ email: string }>("/auth/me"),
  signup: (email: string, password: string) =>
    call<{ email: string }>("/auth/signup", { method: "POST", body: JSON.stringify({ email, password }) }),
  login: (email: string, password: string) =>
    call<{ email: string }>("/auth/login", { method: "POST", body: JSON.stringify({ email, password }) }),
  logout: () => call<void>("/auth/logout", { method: "POST" }),
  deleteAccount: () => call<void>("/auth/account", { method: "DELETE" }),

  listDocuments: () => call<{ documents: DocumentSummary[] }>("/documents").then((r) => r.documents),
  upload: (file: File, replaceDocumentId?: string) => {
    const form = new FormData();
    if (replaceDocumentId) form.append("replaceDocumentId", replaceDocumentId);
    form.append("file", file);
    return call<{ documentId: string; version: number }>("/documents", { method: "POST", body: form });
  },
  deleteDocument: (id: string) => call<void>(`/documents/${id}`, { method: "DELETE" }),

  ask: (question: string, history: { question: string; answer: string }[], documentIds?: string[]) =>
    call<ChatAnswer>("/chat", { method: "POST", body: JSON.stringify({ question, history, documentIds }) }),
};
