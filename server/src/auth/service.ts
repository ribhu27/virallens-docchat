import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import type { Db } from "../db/index.ts";
import { HttpError } from "../documents/service.ts";

const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number) => Promise<Buffer>;
const SESSION_DAYS = 7;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [scheme, saltB64, keyB64] = stored.split("$");
  if (scheme !== "scrypt" || !saltB64 || !keyB64) return false;
  const expected = Buffer.from(keyB64, "base64");
  const actual = await scrypt(password, Buffer.from(saltB64, "base64"), expected.length);
  return timingSafeEqual(actual, expected);
}

// Only a hash of the session token is stored, so a database leak doesn't leak sessions.
const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

// A real hash to compare against when the email doesn't exist, so timing doesn't reveal accounts.
const DUMMY_HASH = hashPassword("dummy-password-for-timing");

export function createAuthService(db: Db) {
  async function createSession(userId: string) {
    const token = randomBytes(32).toString("base64url");
    const expires = new Date(Date.now() + SESSION_DAYS * 86_400_000);
    await db.query(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`, [
      hashToken(token),
      userId,
      expires,
    ]);
    return { token, expires };
  }

  return {
    async signup(email: string, password: string) {
      const passwordHash = await hashPassword(password);
      const rows = await db.query<{ id: string }>(
        `INSERT INTO users (email, password_hash) VALUES ($1, $2) ON CONFLICT (email) DO NOTHING RETURNING id`,
        [email, passwordHash],
      );
      if (!rows[0]) throw new HttpError(409, "An account with this email already exists.");
      return { userId: rows[0].id, session: await createSession(rows[0].id) };
    },

    async login(email: string, password: string) {
      const [user] = await db.query<{ id: string; password_hash: string }>(
        `SELECT id, password_hash FROM users WHERE email = $1`,
        [email],
      );
      const ok = await verifyPassword(password, user?.password_hash ?? (await DUMMY_HASH));
      if (!user || !ok) throw new HttpError(401, "Incorrect email or password.");
      return { userId: user.id, session: await createSession(user.id) };
    },

    async userForToken(token: string | undefined) {
      if (!token) return null;
      const [row] = await db.query<{ id: string; email: string }>(
        `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = $1 AND s.expires_at > now()`,
        [hashToken(token)],
      );
      return row ?? null;
    },

    async logout(token: string | undefined) {
      if (token) await db.query(`DELETE FROM sessions WHERE token_hash = $1`, [hashToken(token)]);
    },

    /** Deletes the account and, by cascade, every document, version, chunk and session. */
    async deleteAccount(userId: string) {
      await db.query(`DELETE FROM users WHERE id = $1`, [userId]);
    },
  };
}

export type AuthService = ReturnType<typeof createAuthService>;
