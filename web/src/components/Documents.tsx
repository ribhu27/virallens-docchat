"use client";

import { useRef, useState } from "react";
import { api, type DocumentSummary } from "@/lib/api";

const ACCEPT = ".pdf,.txt,.md,application/pdf,text/plain,text/markdown";

export function Documents({ docs, onChanged }: { docs: DocumentSummary[] | null; onChanged: () => Promise<void> }) {
  const [errors, setErrors] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  async function uploadFiles(files: File[], replaceDocumentId?: string) {
    setErrors([]);
    setUploading((n) => n + files.length);
    for (const file of files) {
      try {
        await api.upload(file, replaceDocumentId);
      } catch (err) {
        setErrors((e) => [...e, `${file.name}: ${(err as Error).message}`]);
      } finally {
        setUploading((n) => n - 1);
        await onChanged();
      }
    }
  }

  return (
    <aside
      className={`flex w-80 shrink-0 flex-col border-r border-stone-200 bg-white ${dragging ? "bg-stone-50 ring-2 ring-stone-400 ring-inset" : ""}`}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        void uploadFiles([...e.dataTransfer.files]);
      }}
    >
      <div className="border-b border-stone-200 p-4">
        <button
          onClick={() => inputRef.current?.click()}
          className="w-full rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-700"
        >
          {uploading ? `Uploading ${uploading}…` : "Upload documents"}
        </button>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT}
          hidden
          onChange={(e) => {
            void uploadFiles([...(e.target.files ?? [])]);
            e.target.value = "";
          }}
        />
        <p className="mt-2 text-xs text-stone-500">
          PDF, .txt or .md, up to 25 MB. Or drop files here. A file with the same name as an existing document
          replaces it as a new version.
        </p>
        {errors.map((e) => (
          <p key={e} role="alert" className="mt-2 text-xs text-red-700">
            {e}
          </p>
        ))}
      </div>

      <ul className="min-h-0 flex-1 overflow-y-auto p-2">
        {docs === null && <li className="p-3 text-sm text-stone-500">Loading…</li>}
        {docs?.length === 0 && <li className="p-3 text-sm text-stone-500">No documents yet.</li>}
        {docs?.map((d) => (
          <DocumentRow key={d.id} doc={d} onChanged={onChanged} onReplace={(f) => uploadFiles([f], d.id)} />
        ))}
      </ul>
    </aside>
  );
}

function DocumentRow({
  doc,
  onChanged,
  onReplace,
}: {
  doc: DocumentSummary;
  onChanged: () => Promise<void>;
  onReplace: (file: File) => void;
}) {
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const replaceRef = useRef<HTMLInputElement>(null);

  return (
    <li className="group rounded-lg p-3 hover:bg-stone-50">
      <div className="flex items-start justify-between gap-2">
        <span className="break-all text-sm font-medium" title={doc.title}>
          {doc.title}
        </span>
        <StatusBadge doc={doc} />
      </div>
      <div className="mt-1 text-xs text-stone-500">
        {doc.version !== null && `Version ${doc.version}`}
        {doc.pageCount !== null && ` · ${doc.pageCount} page${doc.pageCount === 1 ? "" : "s"}`}
        {doc.pendingVersion !== null && ` · processing version ${doc.pendingVersion}`}
      </div>
      {doc.error && <p className="mt-1 text-xs text-red-700">{doc.error}</p>}

      {!confirming ? (
        <div className="mt-2 flex gap-3 text-xs text-stone-500 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100">
          <button className="hover:text-stone-900" onClick={() => replaceRef.current?.click()}>
            Upload new version
          </button>
          <button className="hover:text-red-700" onClick={() => setConfirming(true)}>
            Delete
          </button>
          <input
            ref={replaceRef}
            type="file"
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onReplace(f);
              e.target.value = "";
            }}
          />
        </div>
      ) : (
        <div className="mt-2 rounded bg-red-50 p-2 text-xs">
          <p className="text-red-800">Delete this document and all its versions permanently?</p>
          <div className="mt-2 flex gap-2">
            <button
              disabled={deleting}
              className="rounded bg-red-700 px-2 py-1 text-white disabled:opacity-50"
              onClick={async () => {
                setDeleting(true);
                try {
                  await api.deleteDocument(doc.id);
                } finally {
                  await onChanged();
                }
              }}
            >
              Delete
            </button>
            <button className="rounded px-2 py-1" onClick={() => setConfirming(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </li>
  );
}

function StatusBadge({ doc }: { doc: DocumentSummary }) {
  const style = {
    ready: "bg-emerald-50 text-emerald-800",
    processing: "bg-amber-50 text-amber-800",
    failed: "bg-red-50 text-red-800",
  }[doc.status];
  const label = { ready: "Ready", processing: "Processing…", failed: "Failed" }[doc.status];
  return <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs ${style}`}>{label}</span>;
}
