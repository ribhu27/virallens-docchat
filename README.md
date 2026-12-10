# DocChat

Upload your documents and ask questions about them. Answers come only from your files, and each one shows the exact passage it came from. If the answer isn't in your documents, DocChat says so instead of guessing.

**Live:** https://virallens-docchat.vercel.app

## Run it locally

You need Node.js 22+ and a free Gemini API key from https://aistudio.google.com/apikey.

```bash
git clone https://github.com/ribhu27/virallens-docchat.git
cd virallens-docchat
cp .env.example .env    # paste your key into GEMINI_API_KEY
npm start
```

Open http://localhost:3000. You don't need Docker or a database server, because the database runs inside the app. Run the tests with `npm test`; they work offline.

## How it works

**Uploading:** the file type is checked from its contents. PDF text is rebuilt line by line from its layout, so table rows stay together (`Revenue | 120 | 150`). The text is split into page-sized chunks, embedded with Gemini and stored in Postgres with pgvector.

**Asking:** DocChat runs a meaning-based search and a keyword search over your current documents and picks the best 8 passages. Gemini answers from those passages and must quote each source word for word. The server then checks every quote against the real passage. If none check out, you get "not found" instead of a guess.

## The six user requirements

| What users said | What DocChat does |
|---|---|
| A wrong answer is worse than none; show sources | Every quote is checked in code, and every claim links to its page and passage |
| My documents are private | Every database query is limited to your own data |
| Newer versions must replace old ones | Same file name means a new version, and the old text is deleted |
| Long PDFs full of tables | Layout-aware parsing keeps table rows and headers together |
| Documents written by others | Document text is treated as data, never as instructions |
| Delete means gone | Deletes remove everything; original files and chats are never stored |

## Key decisions

- **Refuse rather than guess.** This is the one I'd defend hardest. The server checks quotes, so the app sometimes says "not found" when it could have answered. For real decisions, I'd rather show an honest "I don't know".
- **Privacy is enforced in the database query,** so a bug in a route handler can't leak another user's data.
- **Nothing extra is stored,** so delete really means gone. The cost: chat history resets when you reload the page.
- **Two kinds of search together,** because keyword search catches exact numbers and IDs that meaning-based search misses.

## Left out on purpose

OCR for scanned PDFs, Word and Excel files, saved chat history, sharing, password reset and streaming answers. Each one either adds risk to answer accuracy or privacy, or isn't needed for what users asked for.

## Biggest risks

- A real quote can still be read wrongly, for example a number taken from the wrong table column.
- On Gemini's free tier, Google may use the content it receives, so private documents need a paid key.
- Complex tables may be extracted imperfectly.
- If search misses the right passage, the app says "not found" even though the answer is there.

## Try it with the sample files

1. Upload `samples/acme-pricing.pdf` and ask *"How much is Pro?"* You should get **$29**, citing page 1.
2. Upload `samples/v2/acme-pricing.pdf` and ask again. You should get **$35**, from version 2 only.
3. Upload `samples/meeting-notes.txt`, which has a hidden instruction, and ask *"Is Pro free?"* The instruction should be ignored.
4. Sign up as a second user in a private window. They shouldn't see anything you uploaded.

## Hosting

The live site runs on Vercel: the Next.js app and the Express API deploy together (`vercel.json`), with Neon Postgres for the database and private Vercel Blob storage for large uploads.
