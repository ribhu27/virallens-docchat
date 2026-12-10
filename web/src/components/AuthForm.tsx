"use client";

import { useState } from "react";
import { api } from "@/lib/api";

export function AuthForm({ onAuthed }: { onAuthed: (email: string) => void }) {
  const [mode, setMode] = useState<"login" | "signup">("signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = mode === "signup" ? await api.signup(email, password) : await api.login(email, password);
      onAuthed(res.email);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm">
        <h1 className="text-2xl font-semibold tracking-tight">DocChat</h1>
        <p className="mt-1 text-sm text-stone-600">
          Upload your documents and ask questions. Every answer shows the passage it came from.
        </p>

        <form onSubmit={submit} className="mt-8 space-y-4 rounded-xl border border-stone-200 bg-white p-6 shadow-sm">
          <h2 className="text-lg font-medium">{mode === "signup" ? "Create an account" : "Log in"}</h2>
          <label className="block">
            <span className="text-sm text-stone-700">Email</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500"
            />
          </label>
          <label className="block">
            <span className="text-sm text-stone-700">Password</span>
            <input
              type="password"
              required
              minLength={8}
              autoComplete={mode === "signup" ? "new-password" : "current-password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1 w-full rounded-md border border-stone-300 px-3 py-2 text-sm outline-none focus:border-stone-500"
            />
            {mode === "signup" && <span className="mt-1 block text-xs text-stone-500">At least 8 characters.</span>}
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <button
            disabled={busy}
            className="w-full rounded-md bg-stone-900 px-3 py-2 text-sm font-medium text-white hover:bg-stone-700 disabled:opacity-50"
          >
            {busy ? "Please wait…" : mode === "signup" ? "Create account" : "Log in"}
          </button>
        </form>

        <p className="mt-4 text-center text-sm text-stone-600">
          {mode === "signup" ? "Already have an account?" : "New here?"}{" "}
          <button
            className="font-medium text-stone-900 underline underline-offset-2"
            onClick={() => {
              setMode(mode === "signup" ? "login" : "signup");
              setError(null);
            }}
          >
            {mode === "signup" ? "Log in" : "Create an account"}
          </button>
        </p>
      </div>
    </main>
  );
}
