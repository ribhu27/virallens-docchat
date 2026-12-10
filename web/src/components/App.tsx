"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import { AuthForm } from "./AuthForm";
import { Workspace } from "./Workspace";

export function App() {
  const [user, setUser] = useState<string | null | undefined>(undefined);

  useEffect(() => {
    api
      .me()
      .then((u) => setUser(u.email))
      .catch(() => setUser(null));
  }, []);

  if (user === undefined) {
    return <div className="flex h-full items-center justify-center text-sm text-stone-500">Loading…</div>;
  }
  if (user === null) return <AuthForm onAuthed={setUser} />;
  return <Workspace email={user} onSignedOut={() => setUser(null)} />;
}
