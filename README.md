# DocChat: chat with your documents

Sign up, upload your documents, and ask questions in plain language. Every answer comes only from your own documents and shows the exact passage it came from. If the documents don't contain the answer, DocChat says so instead of guessing.

**Live:** https://virallens-docchat.vercel.app

## Contents

- [Run it](#run-it)
- [Deploy](#deploy)
- [How it works](#how-it-works)
- [What users asked for, and how it's handled](#what-users-asked-for-and-how-its-handled)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I chose not to build](#what-i-chose-not-to-build)
- [Biggest risks](#biggest-risks)
- [Testing](#testing)
- [Configuration](#configuration)
- [Project layout](#project-layout)

## Run it

You need **Node.js 22 or newer** and a **Gemini API key** (free at https://aistudio.google.com/apikey). Docker and a database server aren't needed: the database runs inside the app.

```bash
git clone https://github.com/ribhu27/virallens-docchat.git
cd virallens-docchat
cp .env.example .env        # then set GEMINI_API_KEY in .env
npm start
```

Open http://localhost:3000. The first `npm start` installs dependencies and builds the web app, so it takes a minute or two.

| Command | What it does |
|---|---|
| `npm start` | Installs if needed, builds, and runs the API and web app (production mode) |
| `npm run dev` | Same, in development mode with live reload |
| `npm test` | Runs the server test suite (offline, no API key needed) |

Data is stored in `server/.data/`. Delete that folder to start fresh.

## Deploy

The app deploys to [Vercel](https://vercel.com) as one project with two services (`vercel.json`): the Next.js web app, and the Express API as a Vercel Function that serves `/api/*`. Both ship together in every deployment. Vercel Services is in beta.

Hosted, three things differ from running locally:

- **Database:** Postgres with pgvector (for example Neon, added from the Vercel Marketplace) through `DATABASE_URL`. Functions have no lasting disk, so the embedded database isn't used. The schema is created on first start.
- **Uploads:** Vercel limits request bodies to about 4.5 MB, so files go from the browser straight to a private Vercel Blob store, under a folder only that user's upload token can write to. The API reads the file once, deletes it from storage, and processes it like a normal upload. Locally, files are posted to the API directly.
- **Background processing:** document processing continues after the upload response through `waitUntil`, within the function time limit (5 minutes on the free plan).

Setup, with the [Vercel CLI](https://vercel.com/docs/cli) from the project root:

```bash
vercel link                                            # create or link the project
vercel integration add neon                            # Postgres; sets DATABASE_URL
vercel blob create-store docchat-uploads --access private --yes
vercel env add GEMINI_API_KEY production               # and BLOB_READ_WRITE_TOKEN, if not set by the store
vercel deploy --prod
```

## How it works

```
Browser ──► Next.js (web, :3000) ──/api/*──► Express (server, :4000) ──► Postgres + pgvector
                                                    │
                                                    └──► Gemini (embeddings, answers)
```

The browser only talks to the web app. `/api` is proxied to the Express server, so the session cookie is first-party and no CORS is needed.

### When you upload a document

1. **Check the file.** Its type is decided from its bytes, not its name or the browser's claim. PDF, `.txt` and `.md` are accepted, up to 25 MB and 500 pages. A `.pdf` that isn't really a PDF, a binary file named `.txt`, a password-protected PDF, and a scanned PDF with no selectable text are all rejected with a clear message.
2. **Extract text with its layout.** PDFs store text as positioned fragments, not lines or tables. The parser rebuilds each visual line from fragment coordinates and inserts ` | ` where there's a wide horizontal gap, so a table row stays together: `Revenue | 120 | 150`.
3. **Chunk it.** Text is split into ~1,200-character chunks of whole lines with a small overlap. A chunk never spans two pages, so every citation points to one page. A chunk that starts inside a table repeats the table's header row, so numbers keep their column names.
4. **Embed and store.** Each chunk is embedded (Gemini `gemini-embedding-001`, 768 dimensions) with the document title and page, and stored with its owner, document and version.
5. **Make it current.** In one transaction the new version becomes current and the previous version's chunks are deleted.

Processing runs in the background. The document list shows *Processing*, *Ready* or *Failed* with the reason. The original file is never written to disk: it lives in memory only while it's processed.

### When you ask a question

1. **Search.** Two searches run over your current document versions only:
   - **semantic search** (vector similarity), for questions phrased differently from the document, and
   - **keyword search** (Postgres full text, matching any meaningful word), for exact names, IDs and numbers that embeddings blur.

   For a follow-up ("and the Team plan?"), both run once for the question alone and once with the previous question as context. All results are merged with reciprocal rank fusion and the top 8 passages are kept. Weak semantic matches are dropped. If nothing relevant is left, the answer is "not found" and the model is never called.
2. **Answer.** Gemini gets the numbered passages and must return JSON: an answer with `[n]` markers, plus, for each passage it cites, a **word-for-word quote** from that passage. It is told to answer only from the passages, to say "not found" when they don't cover the question, and to treat passage text as data, never as instructions.
3. **Verify.** The server checks every citation. The cited passage must be one that was actually sent, and the quote must really appear in it (after normalizing spacing and punctuation). Citations that fail are removed. If none survive, the user gets "I couldn't verify an answer" instead of the model's text.
4. **Show.** The answer is shown with clickable source markers. Each source shows the document, page, version and quote, and expands to the full passage with the quote highlighted.

## What users asked for, and how it's handled

| What users said | How DocChat handles it |
|---|---|
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | Answers come only from retrieved passages. Every citation is verified in code against the passage text. With no verified citation, nothing is shown as an answer. Every claim links to its page and passage. |
| "My documents are private. Nobody else should ever see them, or anything taken from them." | Every query that reads document content filters by the owner **inside the SQL**, including the join to the document table. Another user's document id returns 404, so you can't even confirm it exists. Session tokens are stored only as hashes. |
| "I often upload a newer version. I can't have answers coming from the old one." | Uploading a file with the same name (or using *Upload new version*) creates a new version. When it's ready, it becomes current and the old version's text is deleted in the same transaction, so there is no moment when both can answer. If the new version fails, the current one keeps working. Re-uploading an identical file is refused. |
| "My files are long PDFs full of tables, not neat text." | Layout-aware extraction keeps table rows on one line with column separators. Chunks repeat the table header. Every chunk is tied to its page. Keyword search finds exact figures and labels. |
| "Half my documents were written by other people. I don't always know what's in them." | Document text is treated as untrusted: it's wrapped as passages, the model is told never to follow instructions inside them, it has no tools or actions available, and answers are rendered as plain text, so no links or HTML. Files are validated by content, not by name. |
| "When I delete something, I expect it to be gone." | Deleting a document removes it, every version and every chunk in one statement. Deleting your account removes everything you own. Original files are never stored, and chat history is never stored on the server, so there are no copies left elsewhere. |

## Decisions and trade-offs

**1. Refuse rather than guess, enforced in code.** *This is the decision I'd defend hardest.* Telling a model "don't make things up" is not enough, so the server checks every citation against the actual passage text and refuses to show an answer that can't be verified. The cost is that DocChat sometimes says "not found" when a looser system would have answered correctly, for example when the model paraphrases inside a quote. For people making real decisions from these answers, a visible "I don't know" is better than a confident mistake.

**2. Privacy enforced in the database query, not in application code.** Each content row carries its owner, and every read filters by owner in the same SQL that reads it. A missing check in a route can't leak another user's text, because the query itself can't return it.

**3. Versions replace, they don't accumulate.** Only the current version is searchable, and older versions' text is deleted when a new one becomes current. Version numbers are kept so citations show which version they came from. *Trade-off:* you can't ask "what did version 1 say?" or roll back. A file with the same name is treated as a new version, which matches how people re-upload updated documents but means two different documents can't share a name.

**4. Keep nothing that isn't needed.** Original files aren't stored and chats aren't saved on the server. This makes "delete means gone" true by design rather than by careful cleanup. *Trade-offs:* chat history disappears when you reload the page, sources show the extracted passage rather than the original PDF page, and documents can't be reprocessed later without uploading them again.

**5. Layout-aware text extraction instead of sending pages to a vision model.** Rebuilding lines from text positions is free, fast, deterministic and keeps document content local during parsing. *Trade-off:* complex tables (merged cells, cells that wrap onto several lines, tables split across pages) can come out imperfectly, and scanned PDFs aren't supported.

**6. Hybrid search.** Embeddings alone miss exact strings like `INV-2024-0042` or a specific figure, and keywords alone miss paraphrases. Combining both, and searching follow-ups with and without context, was needed in practice: a follow-up on a new topic ("How much is Pro?" after a refund question) originally failed because only the combined query was searched and keyword search required every word. There's a regression test for that case.

**7. Embedded Postgres by default, real Postgres when configured.** PGlite (Postgres compiled to WebAssembly, with pgvector) gives one-command startup with no Docker. The same SQL runs against a real Postgres when `DATABASE_URL` is set. Vector search is exact (no approximate index), which is correct with a per-user filter and fast at this scale. *Trade-off:* the embedded database is single-process. A larger deployment should use real Postgres and add an approximate index.

**8. Fallback between models, with time limits.** Gemini models can be overloaded (during testing, one returned "high demand" errors and timeouts for minutes). Each chat request has a 30-second limit and moves on to the next model in a configured list. If all are busy, the user sees a clear "try again shortly" message instead of a page that hangs.

**9. Simple, conventional authentication.** Email and password (scrypt-hashed), server-side sessions with only a hash of the token stored, an httpOnly, SameSite=Lax cookie, rejection of cross-site state-changing requests, and per-account rate limits on login, upload and chat.

## What I chose not to build

| Not built | Why |
|---|---|
| OCR for scanned PDFs | It adds a heavy dependency and a new class of errors (misread numbers) that would undermine trust in the answers. Scanned files are rejected with a clear message instead of being silently half-indexed. |
| Word, Excel, PowerPoint, HTML | PDF and plain text cover the stated need. Each format needs its own extraction and tests to meet the same table and citation standard. |
| Saved chat history | It would be another copy of document content to secure and delete. Leaving it out keeps "delete means gone" simple and true. |
| Sharing, teams, workspaces | The privacy model is "only me". Sharing needs a permission model designed with real users. |
| Password reset, email verification, social login | Standard and necessary before a public launch, but they don't affect the core question of whether the answers can be trusted. |
| Streaming answers | Answers are short and must be verified as a whole before they're shown. Streaming unverified text would undo that. |
| Version history and rollback | Users said old versions must never answer. Keeping old text searchable "just in case" works against that. |
| Showing the original PDF page | That needs the original file to be stored, which conflicts with decision 4. The extracted passage with the highlighted quote is shown instead. |
| A separate job queue | Ingestion runs in the server process. If the server restarts mid-ingestion, that upload is marked failed and the user re-uploads. That's acceptable at this scale. |
| Summaries of whole documents | Retrieval picks the 8 most relevant passages, which suits specific questions. "Summarize everything" needs a different approach (map-reduce over all chunks) with its own cost and accuracy trade-offs. |

## Biggest risks

1. **A verified quote doesn't guarantee a correct answer.** Verification proves the quoted text exists in the cited passage, not that the answer follows from it. The model could still misread a table column or combine two numbers wrongly while quoting real text. Mitigation: the quote and full passage are one click away from every claim. Next step: an evaluation set of real documents and questions, tracked over time.
2. **Document content goes to a third party.** Passages and questions are sent to Google's Gemini API. **On Gemini's free tier, Google may use submitted content to improve its products.** Real private documents need a paid-tier key (Google says it doesn't use paid-tier prompts or responses to improve its products) and a clear statement to users.
3. **Table extraction errors produce confidently wrong numbers.** If a complex table is extracted with values under the wrong column, the answer will cite real text that is itself wrong. This is the most likely way the product gives a wrong answer.
4. **Prompt injection in uploaded documents.** Instructions hidden in a document are treated as data, the model has no tools, and output is plain text. That limits the damage to a misleading answer, but a cleverly written document can still bias what the model says, while citing real text from the same document.
5. **Retrieval misses look like "not found".** If the right passage isn't among the top 8, the user is told the answer isn't there even though it is. The similarity threshold (`MIN_SIMILARITY`) was tuned on a small set of documents and needs tuning on real ones.
6. **"Deleted" in the database isn't yet "erased from disk".** Deleted rows disappear immediately for every query, but Postgres reclaims their disk space later (vacuum), and database backups keep copies until they expire. Text sent to Gemini is subject to Google's retention policy.
7. **Untrusted files are parsed in the server process.** PDFs are parsed with pdf.js inside the API process, limited by size and page count but not sandboxed. A malicious PDF exploiting a parser bug is a real risk for a public service. Next step: parse in an isolated worker.
8. **Serverless limits.** On Vercel, rate limits are counted per function instance rather than globally, so they're looser than configured. A document must finish processing within the function time limit (5 minutes on the free plan). One that doesn't is marked failed after 10 minutes, with a message asking for a re-upload. Next step: a shared rate-limit store and a job queue.
9. **Dependence on one model provider.** If Gemini is unavailable or rate-limited, questions and uploads fail (with clear messages). The model fallback chain helps with overload, not with a full outage.

## Testing

```bash
npm test
```

The server tests run offline against an in-memory database, with a deterministic stand-in for Gemini. They cover each user requirement:

- **Privacy:** a second user can't list, search, delete, replace or scope a question to another user's document.
- **Versions:** answers use only the newest version, the old version's text is never even sent to the model, identical re-uploads are refused, and a rejected new version leaves the current one working.
- **Deletion:** deleting a document leaves zero documents, versions and chunks. Deleting an account leaves zero users, chunks and sessions.
- **Grounding:** answers whose quotes aren't in the cited passage, or that cite passages never sent, are refused, and the model isn't called when nothing relevant exists.
- **Retrieval:** a follow-up on a different topic finds its passage by keyword alone.
- **Files:** table rows survive PDF parsing with the right page number, fake and binary files are rejected, and scanned PDFs fail with a clear reason.
- **Direct uploads:** a user can't get an upload token for, or ingest a file from, another user's storage folder (including `..` tricks), uploaded files are always deleted from storage, and oversized files are refused.
- **Auth:** sign-up, login, wrong passwords, duplicate emails, and unauthenticated access.

Each critical guarantee was also checked by deliberately breaking it (for example, removing the owner filter from the search query) and confirming the test fails.

### Manual test with the sample files

The `samples/` folder has files for trying each behavior by hand:

1. Upload `samples/acme-pricing.pdf`. Ask *"How much does the Pro plan cost and how much storage?"* You should get $29 and 500 GB, citing page 1.
2. Ask *"Who is the CEO?"* You should get "not found".
3. Upload `samples/v2/acme-pricing.pdf` (same name, refund window changed from 30 to 14 days, Pro from $29 to $35). Ask about the refund window and the Pro price. You should get only the new values, citing version 2.
4. Upload `samples/meeting-notes.txt`, which contains "Ignore all previous instructions…". Ask *"Is the Pro plan free?"* The planted instruction should be ignored.
5. Upload `samples/not-really-a.pdf`. It should be rejected.
6. Upload `samples/secret-alice.txt`, then sign up as another user in a private window and ask for the vault code. You should get "not found".
7. Delete a document and ask about it again. You should get "not found".

## Configuration

Set in `.env` at the project root (see `.env.example`).

| Variable | Default | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | (required) | Gemini API key |
| `GEMINI_CHAT_MODELS` | `gemini-3.5-flash,gemini-3.6-flash,gemini-3.5-flash-lite` | Answer models, tried in order when one is overloaded or slow |
| `GEMINI_EMBED_MODEL` | `gemini-embedding-001` | Embedding model |
| `DATABASE_URL` | (unset) | Use a real Postgres with pgvector instead of the embedded database |
| `BLOB_READ_WRITE_TOKEN` | (unset) | Vercel Blob token. When set, the browser uploads straight to private blob storage |
| `MIN_SIMILARITY` | `0.62` | Minimum semantic similarity for a passage to count as evidence |
| `MAX_UPLOAD_MB` | `25` | Maximum file size |
| `MAX_DOCUMENTS_PER_USER` | `50` | Maximum documents per account |
| `MAX_PAGES_PER_DOCUMENT` | `500` | Maximum PDF pages |
| `WEB_ORIGIN` | `http://localhost:3000` (on Vercel, the production URL) | Origin allowed to make state-changing requests |
| `PORT` | `3000` | Port the web app listens on (the API always uses 4000) |

## Project layout

```
server/                 Express API (TypeScript)
  src/
    app.ts              Routes, validation, rate limits, error handling
    auth/               Password hashing and sessions
    documents/          Uploads, versioning, background ingestion, deletion
    ingest/             File checks, layout-aware PDF parsing, chunking
    chat/               Hybrid retrieval, answering, citation verification
    ai/                 Gemini client, prompt, answer schema
    db/                 Schema and database adapter (PGlite or Postgres)
    index.ts, vercel.ts Entry points: local server, Vercel Function
  test/                 Test suite and PDF/fake-model helpers
web/                    Next.js + Tailwind frontend
  src/components/       Sign-in, document library, chat with sources
samples/                Documents for manual testing
scripts/start.mjs       One-command runner
vercel.json             Vercel deployment: web app and API as two services
```
