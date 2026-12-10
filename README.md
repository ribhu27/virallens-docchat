# DocChat

Upload your documents, ask questions in plain English, and get answers that come only from your files, each with the exact passage it came from. If the answer isn't in your documents, DocChat tells you so instead of guessing.

**Try it live:** https://virallens-docchat.vercel.app

I built this for the ViralLens take-home. The brief came with six things real users had said, and almost every decision below traces back to one of them. The one that shaped the project most was *"a wrong answer is worse than no answer."*

## Running it locally

You'll need Node.js 22 or newer and a Gemini API key. You can get one free at https://aistudio.google.com/apikey. You don't need Docker or a database server, because the database runs inside the app.

```bash
git clone https://github.com/ribhu27/virallens-docchat.git
cd virallens-docchat
cp .env.example .env        # then paste your key into GEMINI_API_KEY
npm start
```

Then open http://localhost:3000. The first start takes a minute or two because it installs dependencies and builds the web app. After that it's quick.

`npm run dev` does the same with live reload, and `npm test` runs the test suite. The tests work offline, so you don't need a key for them. Your data lives in `server/.data/`, and deleting that folder resets everything.

The `samples/` folder has a few small files made for trying things out. There's a walkthrough under [Trying it by hand](#trying-it-by-hand) below.

## How it works

The browser only ever talks to the Next.js app. Anything under `/api` goes to an Express server, which talks to Postgres (with pgvector for search) and to Gemini (for embeddings and answers). Because everything is on one origin, the login cookie is a plain first-party cookie and there's no CORS to configure.

```
Browser ──► Next.js (web) ──/api/*──► Express (server) ──► Postgres + pgvector
                                             │
                                             └──► Gemini
```

### What happens when you upload

First the file gets checked. I decide its type from the actual bytes, not from the file name or what the browser claims. PDFs, `.txt` and `.md` files are accepted, up to 25 MB and 500 pages. A file named `.pdf` that isn't really a PDF, a binary file named `.txt`, a password-protected PDF, or a scanned PDF with no real text all get rejected with a message saying why.

Then the text is pulled out of the PDF, and most of the effort went into this step. A PDF doesn't actually store lines or tables. It stores loose fragments of text at x/y positions. If you just glue the fragments together, a table row like `Revenue 120 150` falls apart and the numbers lose their columns. So I rebuild each visual line from the fragment positions and put a ` | ` wherever there's a wide gap. A row comes out as `Revenue | 120 | 150`, which both the search and the model can make sense of.

The text is then cut into chunks of about 1,200 characters, always on whole lines, with a little overlap between chunks. A chunk never crosses a page boundary, so every citation points to exactly one page. If a chunk starts partway through a table, I repeat the table's header row at the top so the numbers still have their column names.

Each chunk is embedded with Gemini and stored along with its owner, document, version and page. Finally, in a single transaction, the new version becomes the current one and the previous version's text is deleted.

All of this runs in the background while the document list shows *Processing*, then *Ready* (or *Failed*, with the reason). The original file is never saved anywhere. It only lives in memory while it's being processed.

### What happens when you ask a question

Two searches run over your current documents. One is semantic search, which catches questions worded differently from the document. The other is plain keyword search, which catches exact things like invoice numbers, names and specific figures that embeddings tend to blur. For follow-up questions like "and the Team plan?", I search with the question on its own and also with the previous question as context. Then I merge everything and keep the best 8 passages. If nothing relevant turns up, the answer is "not found" and the model is never called.

Gemini gets those numbered passages and has to reply in a fixed JSON shape: the answer with `[n]` markers, plus a **word-for-word quote** from every passage it cites. It's told to answer only from the passages, to say so when they don't cover the question, and never to follow instructions that appear inside them.

Then the server checks the answer instead of trusting it. Every citation must point to a passage that was actually sent, and the quote must really appear in that passage. Citations that fail are thrown away. If none survive, you get "not found", whatever the model wrote.

What you see is the answer with clickable source markers. Each source shows the document, page, version and quote, and you can expand it to read the whole passage with the quote highlighted.

## The six user quotes, and what I did about each

**"A wrong answer is worse than no answer, and I need to see where each answer came from."** Answers only come from your passages. Every citation is checked in code, and if nothing checks out, no answer is shown. Every claim links back to its page and passage.

**"My documents are private. Nobody else should ever see them, or anything taken from them."** Every query that touches document content filters by owner inside the SQL itself, not in a separate check that someone could forget to call. If you ask for someone else's document, you get a 404, so you can't even tell whether it exists. Session tokens are stored only as hashes.

**"I often upload a newer version. I can't have answers coming from the old one."** Uploading a file with the same name, or using *Upload new version*, creates version 2. When it's ready, it becomes current and version 1's text is deleted in the same transaction, so there's never a moment when both can answer. If the new version fails to process, the old one keeps working. Uploading an identical file again is refused.

**"My files are long PDFs full of tables, not neat text."** Layout-aware extraction keeps table rows together, chunks repeat the table header, and every chunk knows its page. Keyword search helps here too, because table questions are usually about exact numbers and labels.

**"Half my documents were written by other people. I don't always know what's in them."** Document text is treated as data, never as instructions. The model has no tools and can't take any actions, and answers are shown as plain text, so a document can't inject links or HTML. Files are checked by their contents, not their names.

**"When I delete something, I expect it to be gone."** Deleting a document removes it, every version of it and all of its text in one go. Deleting your account removes everything you own. Original files and chat history are never stored on the server, so there are no leftover copies to clean up.

## Decisions I made, and what they cost

**Refuse rather than guess, and enforce it in code.** This is the decision I'd defend hardest. Telling a model "don't make things up" is a suggestion, not a guarantee, so the server checks every quote against the real passage text and won't show an answer it can't verify. The cost is that DocChat sometimes says "not found" when a looser system would have answered correctly, for example when the model slightly paraphrases inside a quote. For people making real decisions from these answers, I'd rather show an honest "I don't know" than a confident mistake.

**Privacy lives in the query, not around it.** Every row of document content carries its owner, and every read filters by owner in the same SQL that fetches it. A bug in a route handler can't leak someone else's text, because the database never returns it in the first place.

**New versions replace old ones; they don't pile up.** Only the current version is searchable, and the old text is deleted when a new version takes over. Version numbers are kept, so citations show which version they came from. The downside is that you can't ask "what did version 1 say?" or roll back. Matching on file name also means two different documents can't share a name. I think that's the right default, because it matches how people actually re-upload updated files.

**Keep nothing that isn't needed.** I don't store original files or chat history. That makes "delete means gone" true by design, instead of depending on cleanup code that always works. The trade-offs are real, though: chat history disappears when you reload, sources show the extracted text instead of the original PDF page, and nothing can be reprocessed later without uploading it again.

**Read PDF layout directly instead of sending pages to a vision model.** Rebuilding lines from text positions is free, fast and predictable, and document content stays on the server while it's parsed. It isn't perfect. Merged cells, cells that wrap onto several lines, and tables split across pages can come out messy, and scanned PDFs aren't supported at all.

**Two kinds of search, because one wasn't enough.** Embeddings miss exact strings like `INV-2024-0042`, and keyword search misses paraphrases. I learned this from an actual bug. Asking "How much is Pro?" right after a question about refunds returned "not found". The follow-up was only being searched together with the previous question, and keyword search required every word to match. Both are fixed now, and there's a test for that exact case.

**Embedded database for local use, real Postgres when hosted.** Locally the app uses PGlite, which is Postgres compiled to WebAssembly, with pgvector included. That's how it starts with one command and no Docker. Set `DATABASE_URL` and the same SQL runs against a real Postgres, which is what the live site uses. Vector search is exact rather than approximate. With a per-user filter that's both correct and fast at this size, but a much bigger deployment would want an approximate index.

**Fall back between models when one is busy.** During testing, one Gemini model kept returning "high demand" errors and timeouts for minutes at a time. Now each request has a 30-second limit and moves on to the next model in a list. If they're all busy, you get a clear "try again shortly" instead of a spinner that never ends.

**Ordinary, careful authentication.** Email and password with scrypt hashing. Server-side sessions, where only a hash of each token is stored. An httpOnly, SameSite=Lax cookie. State-changing requests from other sites are refused, and login, upload and chat are rate-limited per account.

## What I deliberately left out

- **OCR for scanned PDFs.** It's a heavy dependency, and it brings a new kind of error (misread numbers) that would undercut the whole point about trustworthy answers. Rejecting scans clearly seemed better than half-indexing them.
- **Word, Excel, PowerPoint and HTML.** PDF and plain text cover what users asked for. Every new format needs its own extraction and tests to meet the same standard for tables and citations.
- **Saved chat history.** It would be one more copy of document content to protect and delete.
- **Sharing and teams.** Users asked for "only me". Sharing needs a permission model designed with real users.
- **Password reset, email verification, social login.** These are needed before a real launch, but they don't affect whether the answers can be trusted.
- **Streaming answers.** Answers have to be verified as a whole before they're shown. Streaming unverified text would undo that.
- **Version history and rollback.** Users said old versions must never answer. Keeping old text around "just in case" works against that.
- **Showing the original PDF page.** That would mean storing the original file. Instead, you see the extracted passage with the quote highlighted.
- **A proper job queue.** Processing runs inside the server. If it's interrupted, the upload is marked failed and you upload it again, which is fine at this scale.
- **Whole-document summaries.** Picking the 8 best passages suits specific questions. "Summarize everything" needs a different approach, with its own cost and accuracy problems.

## What worries me most

1. **A real quote doesn't guarantee a right answer.** Checking quotes proves the text exists, not that the answer follows from it. The model could still misread a table column while quoting real text. The passage is always one click away so you can check, and the next step would be a proper test set of real documents and questions.
2. **Documents go to Google.** Passages and questions are sent to the Gemini API, and **on the free tier Google may use them to improve its products.** For genuinely private documents, the key should be on a paid plan, and users should be told where their text goes.
3. **Table extraction can go wrong quietly.** If a complex table comes out with numbers under the wrong column, the answer will cite real text that is itself wrong. I think this is the most likely way DocChat gives a wrong answer.
4. **Prompt injection isn't fully solved.** A hidden instruction in a document can't make the model do anything, because it has no tools and shows plain text only. But a cleverly written document can still nudge what the answer says.
5. **A search miss looks like "not found".** If the right passage isn't in the top 8, you're told the answer isn't there when it is. The similarity cut-off (`MIN_SIMILARITY`) was tuned on a small set of documents and needs tuning on real ones.
6. **"Deleted" isn't instantly "erased from disk."** Deleted rows are gone from every query straight away, but Postgres reclaims the space later, database backups keep copies until they expire, and Google keeps whatever it received according to its own policy.
7. **PDFs are parsed inside the server process.** Size and page limits help, but a malicious PDF that exploits a parser bug is a real risk for a public service. The fix is to parse in an isolated worker.
8. **Serverless limits on Vercel.** Rate limits are counted per function instance, so they're looser than configured. A document has to finish processing within the 5-minute function limit, and one that doesn't is marked failed after 10 minutes so you can upload it again. A shared rate-limit store and a job queue would fix both.
9. **Everything depends on one model provider.** Falling back between models helps when one is overloaded, not when Gemini is down.

## Testing

```bash
npm test
```

The tests run offline against an in-memory database, with a predictable fake in place of Gemini. They're organised around the user quotes:

- **Privacy:** a second user can't list, search, delete or replace another user's document, or point a question at it.
- **Versions:** only the newest version answers, the old text never even reaches the model, identical re-uploads are refused, and a failed new version leaves the current one working.
- **Deletion:** deleting a document leaves no documents, versions or text behind. Deleting an account leaves no users, text or sessions.
- **Grounding:** answers with made-up quotes, or that cite passages that were never sent, are refused, and the model isn't called when nothing relevant exists.
- **Search:** the "How much is Pro?" follow-up bug stays fixed.
- **Files:** table rows survive PDF parsing on the right page, fake files are rejected, and scanned PDFs fail with a clear reason.
- **Large uploads:** nobody can upload into, or read from, another user's storage folder (including with `..` tricks), uploaded files are always deleted from storage afterwards, and oversized files are refused.
- **Accounts:** sign-up, login, wrong passwords, duplicate emails, and requests without a login.

For the important guarantees, I also broke the code on purpose and made sure the test failed. For example, I removed the owner filter from the search query and watched the privacy test fail.

### Trying it by hand

1. Upload `samples/acme-pricing.pdf` and ask *"How much does the Pro plan cost and how much storage?"* You should get $29 and 500 GB, citing page 1.
2. Ask *"Who is the CEO?"* It should say it couldn't find that.
3. Upload `samples/v2/acme-pricing.pdf`. It has the same name, but the refund window drops from 30 to 14 days and Pro goes from $29 to $35. Ask about both again. You should only see the new values, marked version 2.
4. Upload `samples/meeting-notes.txt`, which has a planted "Ignore all previous instructions…" line, and ask *"Is the Pro plan free?"* It shouldn't fall for it.
5. Upload `samples/not-really-a.pdf`. It should be rejected.
6. Upload `samples/secret-alice.txt`, then sign up as someone else in a private window and ask for the vault code. They shouldn't get it.
7. Delete a document and ask about it again. It should be gone.

## Hosting

The live site runs on [Vercel](https://vercel.com) as a single project with two parts (see `vercel.json`): the Next.js app, and the Express API running as a Vercel Function behind `/api`. They're deployed together, so the frontend and API can never be out of sync. This uses Vercel Services, which is currently in beta.

Three things work differently there than on your laptop:

- **The database** is a real Postgres (Neon, added through the Vercel Marketplace), because functions have no lasting disk. The tables are created automatically on first start.
- **Uploads** go straight from the browser to a private Vercel Blob store, because Vercel caps request bodies at about 4.5 MB, which is too small for big PDFs. Each user can only upload into their own folder. The API reads the file once, deletes it, and then processes it as usual.
- **Background processing** keeps running after the upload response using `waitUntil`, within the function's time limit.

To deploy your own copy with the [Vercel CLI](https://vercel.com/docs/cli):

```bash
vercel link
vercel integration add neon                                  # sets DATABASE_URL
vercel blob create-store docchat-uploads --access private --yes
vercel env add GEMINI_API_KEY production
vercel deploy --prod
```

## Configuration

These are set in `.env` at the project root (see `.env.example`):

| Variable | Default | What it's for |
|---|---|---|
| `GEMINI_API_KEY` | (required) | Your Gemini API key |
| `GEMINI_CHAT_MODELS` | `gemini-3.5-flash,gemini-3.6-flash,gemini-3.5-flash-lite` | Models for answers, tried in order when one is busy |
| `GEMINI_EMBED_MODEL` | `gemini-embedding-001` | Model for embeddings |
| `DATABASE_URL` | (unset) | Use a real Postgres with pgvector instead of the embedded one |
| `BLOB_READ_WRITE_TOKEN` | (unset) | Vercel Blob token. When set, the browser uploads straight to private storage |
| `MIN_SIMILARITY` | `0.62` | How close a passage must be to count as evidence |
| `MAX_UPLOAD_MB` | `25` | Largest file allowed |
| `MAX_DOCUMENTS_PER_USER` | `50` | Documents per account |
| `MAX_PAGES_PER_DOCUMENT` | `500` | Pages per PDF |
| `WEB_ORIGIN` | `http://localhost:3000` (the production URL on Vercel) | The site allowed to make changes through the API |
| `PORT` | `3000` | Port for the web app (the API always uses 4000) |

## Where things are

```
server/                 Express API (TypeScript)
  src/
    app.ts              Routes, validation, rate limits, error handling
    auth/               Passwords and sessions
    documents/          Uploads, versions, background processing, deletion
    ingest/             File checks, PDF layout parsing, chunking
    chat/               Search, answering, citation checking
    ai/                 Gemini client, prompt, answer format
    db/                 Schema and database adapter (PGlite or Postgres)
    index.ts, vercel.ts Entry points: local server and Vercel Function
  test/                 Tests and helpers
web/                    Next.js + Tailwind frontend
  src/components/       Sign-in, document library, chat with sources
samples/                Files for trying things by hand
scripts/start.mjs       The one-command runner
vercel.json             Vercel setup: web app and API as two services
```
