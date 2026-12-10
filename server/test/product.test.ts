import { describe, expect, it } from "vitest";
import { fakeAi, makePdf, setup } from "./helpers.ts";

const txt = (s: string) => Buffer.from(s, "utf-8");

describe("auth", () => {
  it("signs up, logs in, rejects wrong passwords and duplicate emails", async () => {
    const { app } = await setup();
    const request = (await import("supertest")).default;
    await request(app).post("/api/auth/signup").send({ email: "A@Test.dev", password: "password123" }).expect(201);
    await request(app).post("/api/auth/signup").send({ email: "a@test.dev", password: "password123" }).expect(409);
    await request(app).post("/api/auth/login").send({ email: "a@test.dev", password: "wrong-password" }).expect(401);
    await request(app).post("/api/auth/login").send({ email: "nobody@test.dev", password: "password123" }).expect(401);
    await request(app).post("/api/auth/login").send({ email: "a@test.dev", password: "password123" }).expect(200);
    await request(app).get("/api/documents").expect(401);
    await request(app).post("/api/chat").send({ question: "hi" }).expect(401);
  });
});

describe("privacy: users never see each other's documents", () => {
  it("isolates listing, search, deletion and replacement", async () => {
    const { user, documents } = await setup();
    const alice = await user();
    const bob = await user();

    const up = await alice
      .post("/api/documents")
      .attach("file", txt("The vault access code is ZEBRA42. Only Alice knows it."), "secret.txt")
      .expect(202);
    await documents.idle();
    const docId = up.body.documentId;

    // Bob can't list it, find it, delete it, or upload over it.
    expect((await bob.get("/api/documents").expect(200)).body.documents).toEqual([]);
    const ask = await bob.post("/api/chat").send({ question: "What is the vault access code ZEBRA42?" }).expect(200);
    expect(ask.body.status).toBe("not_found");
    expect(JSON.stringify(ask.body)).not.toContain("ZEBRA42");
    await bob.delete(`/api/documents/${docId}`).expect(404);
    await bob
      .post("/api/documents")
      .field("replaceDocumentId", docId)
      .attach("file", txt("overwritten"), "x.txt")
      .expect(404);
    // Bob scoping a question to Alice's document id still finds nothing.
    const scoped = await bob.post("/api/chat").send({ question: "vault access code", documentIds: [docId] }).expect(200);
    expect(scoped.body.status).toBe("not_found");

    // Alice still can.
    const own = await alice.post("/api/chat").send({ question: "What is the vault access code?" }).expect(200);
    expect(own.body.status).toBe("answered");
    expect(own.body.citations[0].documentTitle).toBe("secret.txt");
  });
});

describe("versions: answers come only from the newest version", () => {
  it("replaces old content and refuses identical re-uploads", async () => {
    const ai = fakeAi();
    const { user, documents } = await setup(ai);
    const alice = await user();

    await alice.post("/api/documents").attach("file", txt("Refund policy: the refund window is 30 days."), "policy.txt").expect(202);
    await documents.idle();
    await alice.post("/api/documents").attach("file", txt("Refund policy: the refund window is 14 days."), "policy.txt").expect(202);
    await documents.idle();

    const list = (await alice.get("/api/documents")).body.documents;
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ title: "policy.txt", version: 2, status: "ready" });

    const res = await alice.post("/api/chat").send({ question: "How long is the refund window?" }).expect(200);
    expect(res.body.status).toBe("answered");
    // The model was never even shown the old version.
    expect(ai.lastSources.map((s) => s.text).join(" ")).not.toContain("30 days");
    expect(res.body.citations[0].version).toBe(2);

    await alice.post("/api/documents").attach("file", txt("Refund policy: the refund window is 14 days."), "policy.txt").expect(409);
  });

  it("a rejected new version leaves the current one answering", async () => {
    const { user, documents } = await setup();
    const alice = await user();
    await alice.post("/api/documents").attach("file", txt("Shipping takes 5 business days."), "ship.txt").expect(202);
    await documents.idle();
    // A broken "new version" must not take the working one down.
    await alice.post("/api/documents").attach("file", Buffer.from([0x00, 0x01, 0x02]), "ship.txt").expect(400);
    const list = (await alice.get("/api/documents")).body.documents;
    expect(list[0]).toMatchObject({ version: 1, status: "ready" });
  });
});

describe("deletion: deleted means gone", () => {
  it("removes the document, all versions and all chunks", async () => {
    const { user, documents, db } = await setup();
    const alice = await user();
    const up = await alice.post("/api/documents").attach("file", txt("Project Falcon launches in March."), "falcon.txt");
    await documents.idle();
    await alice.post("/api/documents").attach("file", txt("Project Falcon launches in April."), "falcon.txt");
    await documents.idle();

    await alice.delete(`/api/documents/${up.body.documentId}`).expect(204);

    const left = await db.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM documents)::int + (SELECT count(*) FROM document_versions)::int + (SELECT count(*) FROM chunks)::int AS n`,
    );
    expect(left[0]!.n).toBe(0);
    const res = await alice.post("/api/chat").send({ question: "When does Project Falcon launch?" }).expect(200);
    expect(res.body.status).toBe("not_found");
  });

  it("deleting the account deletes everything it owned", async () => {
    const { user, documents, db } = await setup();
    const alice = await user();
    await alice.post("/api/documents").attach("file", txt("Alice's notes."), "notes.txt");
    await documents.idle();
    await alice.delete("/api/auth/account").expect(204);
    const [row] = await db.query<{ n: number }>(
      `SELECT (SELECT count(*) FROM users)::int + (SELECT count(*) FROM chunks)::int + (SELECT count(*) FROM sessions)::int AS n`,
    );
    expect(row!.n).toBe(0);
    await alice.get("/api/documents").expect(401);
  });
});

describe("grounding: no verified source, no answer", () => {
  it("rejects answers whose quotes are not in the cited passage", async () => {
    const ai = fakeAi({
      answer: async () => ({
        status: "answered",
        answer: "The CEO's salary is $9 million [1].",
        citations: [{ source: 1, quote: "the CEO earns $9 million per year" }],
      }),
    });
    const { user, documents } = await setup(ai);
    const alice = await user();
    await alice.post("/api/documents").attach("file", txt("The company has 40 employees in Berlin."), "company.txt");
    await documents.idle();
    const res = await alice.post("/api/chat").send({ question: "How many employees does the company have?" }).expect(200);
    expect(res.body.status).toBe("not_found");
    expect(res.body.answer).not.toContain("$9 million");
  });

  it("rejects citations that point at passages that were never sent", async () => {
    const ai = fakeAi({
      answer: async () => ({ status: "answered", answer: "Yes [7].", citations: [{ source: 7, quote: "employees" }] }),
    });
    const { user, documents } = await setup(ai);
    const alice = await user();
    await alice.post("/api/documents").attach("file", txt("The company has 40 employees."), "company.txt");
    await documents.idle();
    const res = await alice.post("/api/chat").send({ question: "employees?" }).expect(200);
    expect(res.body.status).toBe("not_found");
  });

  it("doesn't call the model at all when nothing relevant exists", async () => {
    let called = false;
    const ai = fakeAi({
      answer: async () => {
        called = true;
        throw new Error("should not be called");
      },
    });
    const { user } = await setup(ai);
    const alice = await user();
    const res = await alice.post("/api/chat").send({ question: "What is the refund policy?" }).expect(200);
    expect(res.body.status).toBe("not_found");
    expect(called).toBe(false);
  });
});

describe("retrieval", () => {
  // Regression: "How much is Pro?" after a refund question returned "not found". The
  // follow-up was searched only together with the refund question, and keyword search
  // required every word ("much") to appear in the passage.
  it("finds the right passage for a follow-up on a different topic, by keyword alone", async () => {
    const ai = fakeAi();
    // Semantic matching effectively off: only keyword search can find the passage.
    const { user, documents } = await setup(ai, { MIN_SIMILARITY: "0.99" });
    const alice = await user();
    await alice.post("/api/documents").attach("file", txt("Plan | Monthly price\nStarter | $9\nPro | $35"), "pricing.txt");
    await alice.post("/api/documents").attach("file", txt("Refunds: request one within 14 days of purchase."), "refunds.txt");
    await documents.idle();

    const res = await alice
      .post("/api/chat")
      .send({
        question: "How much is Pro?",
        history: [{ question: "How long is the refund window?", answer: "14 days [1]." }],
      })
      .expect(200);
    expect(ai.lastSources.map((s) => s.text).join("\n")).toContain("Pro | $35");
    expect(res.body.status).toBe("answered");
  });
});

describe("files", () => {
  it("keeps table rows together when parsing PDFs", async () => {
    const ai = fakeAi();
    const { user, documents } = await setup(ai);
    const alice = await user();
    const pdf = makePdf([
      [
        { x: 72, y: 720, text: "Quarterly results" },
        { x: 72, y: 690, text: "Metric" },
        { x: 250, y: 690, text: "Q1" },
        { x: 350, y: 690, text: "Q2" },
        { x: 72, y: 675, text: "Revenue" },
        { x: 250, y: 675, text: "120" },
        { x: 350, y: 675, text: "150" },
      ],
      [{ x: 72, y: 720, text: "Page two talks about hiring plans for the Berlin office in detail." }],
    ]);
    await alice.post("/api/documents").attach("file", pdf, "results.pdf").expect(202);
    await documents.idle();

    const list = (await alice.get("/api/documents")).body.documents;
    expect(list[0]).toMatchObject({ status: "ready", pageCount: 2 });

    const res = await alice.post("/api/chat").send({ question: "What was revenue in Q2?" }).expect(200);
    const passage = ai.lastSources.find((s) => s.text.includes("Revenue"))!;
    expect(passage.page).toBe(1);
    expect(passage.text).toContain("Metric | Q1 | Q2");
    expect(passage.text).toContain("Revenue | 120 | 150");
    expect(res.body.citations[0].page).toBe(1);
  });

  it("rejects files that aren't what they claim to be", async () => {
    const { user } = await setup();
    const alice = await user();
    const bad = await alice.post("/api/documents").attach("file", txt("not really a pdf"), "report.pdf").expect(400);
    expect(bad.body.error).toMatch(/isn't a valid PDF/);
    await alice.post("/api/documents").attach("file", txt("hello"), "image.png").expect(400);
    await alice.post("/api/documents").attach("file", Buffer.from([0x50, 0x00, 0x41]), "notes.txt").expect(400);
  });

  it("marks scanned (image-only) PDFs as failed with a clear reason", async () => {
    const { user, documents } = await setup();
    const alice = await user();
    await alice.post("/api/documents").attach("file", makePdf([[]]), "scan.pdf").expect(202);
    await documents.idle();
    const [doc] = (await alice.get("/api/documents")).body.documents;
    expect(doc.status).toBe("failed");
    expect(doc.error).toMatch(/scanned/);
  });
});
