import { beforeEach, describe, expect, it, vi } from "vitest";
import { setup } from "./helpers.ts";

// Stand-in for Vercel Blob storage: an in-memory map of pathname -> bytes.
const store = new Map<string, Buffer>();
vi.mock("@vercel/blob", () => ({
  get: vi.fn(async (pathname: string) => {
    const data = store.get(pathname);
    if (!data) return null;
    return { statusCode: 200, stream: new Blob([new Uint8Array(data)]).stream() };
  }),
  del: vi.fn(async (pathname: string) => {
    store.delete(pathname);
  }),
}));

const BLOB = { BLOB_READ_WRITE_TOKEN: "vercel_blob_rw_test_token" };

beforeEach(() => store.clear());

describe("direct uploads (large files via blob storage)", () => {
  it("are off unless a blob store is configured", async () => {
    const { user } = await setup();
    const alice = await user();
    expect((await alice.get("/api/config").expect(200)).body.directUpload).toBe(false);
    await alice.post("/api/documents/from-upload").send({ pathname: "x", filename: "x.txt" }).expect(404);
  });

  it("ingest the user's own upload, then delete it from storage", async () => {
    const { user, documents } = await setup(undefined, BLOB);
    const alice = await user();
    const { id } = (await alice.get("/api/auth/me").expect(200)).body;
    const pathname = `uploads/${id}/policy-AbC123.txt`;
    store.set(pathname, Buffer.from("The refund window is 30 days."));

    await alice.post("/api/documents/from-upload").send({ pathname, filename: "policy.txt" }).expect(202);
    await documents.idle();

    expect(store.has(pathname)).toBe(false); // the original file is never kept
    const [doc] = (await alice.get("/api/documents").expect(200)).body.documents;
    expect(doc).toMatchObject({ title: "policy.txt", status: "ready", version: 1 });
  });

  it("refuse files under another user's prefix", async () => {
    const { user } = await setup(undefined, BLOB);
    const alice = await user();
    const bob = await user();
    const { id: aliceId } = (await alice.get("/api/auth/me").expect(200)).body;
    const pathname = `uploads/${aliceId}/secret-XyZ.txt`;
    store.set(pathname, Buffer.from("Vault code ZEBRA42"));

    await bob.post("/api/documents/from-upload").send({ pathname, filename: "secret.txt" }).expect(403);
    const { id: bobId } = (await bob.get("/api/auth/me").expect(200)).body;
    for (const sneaky of [`uploads/${bobId}/../${aliceId}/secret-XyZ.txt`, `uploads/${bobId}//x`, `uploads/${bobId}/a\\b`]) {
      await bob.post("/api/documents/from-upload").send({ pathname: sneaky, filename: "s.txt" }).expect(403);
    }
    expect((await bob.get("/api/documents").expect(200)).body.documents).toEqual([]);
    expect(store.has(pathname)).toBe(true); // bob's attempt didn't touch it
  });

  it("refuse upload tokens for another user's prefix", async () => {
    const { user } = await setup(undefined, BLOB);
    const bob = await user();
    const res = await bob
      .post("/api/uploads/token")
      .send({ type: "blob.generate-client-token", payload: { pathname: "uploads/someone-else/a.pdf", clientPayload: null, multipart: false } });
    expect(res.status).toBe(403);
  });

  it("reject oversized files and still delete them", async () => {
    const { user } = await setup(undefined, { ...BLOB, MAX_UPLOAD_MB: "1" });
    const alice = await user();
    const { id } = (await alice.get("/api/auth/me").expect(200)).body;
    const pathname = `uploads/${id}/big.txt`;
    store.set(pathname, Buffer.alloc(1024 * 1024 + 1, 97));

    await alice.post("/api/documents/from-upload").send({ pathname, filename: "big.txt" }).expect(413);
    expect(store.has(pathname)).toBe(false);
  });
});
