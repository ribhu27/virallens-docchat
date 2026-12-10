"use client";

import { useCallback, useEffect, useState } from "react";
import { api, type DocumentSummary } from "@/lib/api";
import { Chat } from "./Chat";
import { Documents } from "./Documents";

export function Workspace({ email, onSignedOut }: { email: string; onSignedOut: () => void }) {
  const [docs, setDocs] = useState<DocumentSummary[] | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const refresh = useCallback(
    () =>
      api.listDocuments().then(setDocs, (err) => {
        if ((err as { status?: number }).status === 401) onSignedOut();
      }),
    [onSignedOut],
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  // Poll while anything is being processed.
  const busy = docs?.some((d) => d.status === "processing" || d.pendingVersion !== null);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(refresh, 2000);
    return () => clearInterval(t);
  }, [busy, refresh]);

  return (
    <div className="flex h-full flex-col">
      <header className="flex items-center justify-between border-b border-stone-200 bg-white px-5 py-3">
        <span className="font-semibold tracking-tight">DocChat</span>
        <div className="relative">
          <button onClick={() => setMenuOpen(!menuOpen)} className="text-sm text-stone-600 hover:text-stone-900">
            {email} ▾
          </button>
          {menuOpen && (
            <div className="absolute right-0 z-10 mt-2 w-64 rounded-lg border border-stone-200 bg-white p-2 text-sm shadow-lg">
              <button
                className="w-full rounded px-3 py-2 text-left hover:bg-stone-100"
                onClick={async () => {
                  await api.logout();
                  onSignedOut();
                }}
              >
                Log out
              </button>
              {!confirmDelete ? (
                <button
                  className="w-full rounded px-3 py-2 text-left text-red-700 hover:bg-red-50"
                  onClick={() => setConfirmDelete(true)}
                >
                  Delete account and all documents
                </button>
              ) : (
                <div className="rounded bg-red-50 p-3">
                  <p className="text-red-800">This permanently deletes your account and every document. Continue?</p>
                  <div className="mt-2 flex gap-2">
                    <button
                      className="rounded bg-red-700 px-3 py-1 text-white"
                      onClick={async () => {
                        await api.deleteAccount();
                        onSignedOut();
                      }}
                    >
                      Delete everything
                    </button>
                    <button className="rounded px-3 py-1" onClick={() => setConfirmDelete(false)}>
                      Cancel
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <Documents docs={docs} onChanged={refresh} />
        <Chat docs={docs ?? []} />
      </div>
    </div>
  );
}
