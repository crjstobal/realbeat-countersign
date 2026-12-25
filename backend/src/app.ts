import { type AttestConfig, AttestError, verifyAssertion, verifyAttestation, verifyP256 } from "./attest.ts";
import { equal, fromBase64, randomBytes, randomCode, randomInt, sha256, toBase64, utf8 } from "./bytes.ts";

export interface Env {
  DB: D1Database;
  APPLE_APP_ID: string;
  APP_ATTEST_ENV: "development" | "production";
}

const MINUTE = 60_000;
const OPEN_WINDOW = 5 * MINUTE;   // time to open the check on the phone
const RUN_WINDOW = 2 * MINUTE;    // time to finish once the gestures are revealed
const RETENTION = 24 * 60 * MINUTE;
const GESTURES = ["blink_3", "smile", "surprise"] as const;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

interface Member {
  id: string; name: string; attest_public_key: string; identity_public_key: string; counter: number; created_at: number;
}
interface Check {
  id: string; member_id: string; verifier_token_hash: string; purpose: string; nonce: string; gestures: string;
  prompt_delay_ms: number; status: string; reason: string | null; expires_at: number; resolved_at: number | null;
}

/** Exactly what the phone signs. Booleans only: no heart rate ever leaves the device. */
interface Payload {
  v: 1; action: "countersign"; checkId: string; memberId: string; nonce: string; purpose: string;
  liveness: { pulseBefore: boolean; pulseAfter: boolean; faceContinuous: boolean; gestures: string[] };
}

const json = (data: unknown, status = 200) =>
  Response.json(data, { status, headers: { "cache-control": "no-store" } });

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) throw new HttpError(400, `Invalid ${name}`);
  return value.trim();
}

function bytes(value: unknown, name: string, max: number) {
  try { return fromBase64(text(value, name, max)); } catch { throw new HttpError(400, `Invalid ${name}`); }
}

const hash = async (s: string) => toBase64(await sha256(utf8(s)));

export function createApp(rootPem: string) {
  const config = (env: Env): AttestConfig => ({ appId: env.APPLE_APP_ID, environment: env.APP_ATTEST_ENV, rootPem });

  async function member(env: Env, id: string): Promise<Member> {
    const row = await env.DB.prepare("SELECT * FROM members WHERE id = ?").bind(id).first<Member>();
    if (!row) throw new HttpError(404, "Unknown contact code");
    return row;
  }

  async function liveCheck(env: Env, id: string, memberId: string): Promise<Check> {
    const row = await env.DB.prepare("SELECT * FROM checks WHERE id = ?").bind(id).first<Check>();
    if (!row) throw new HttpError(404, "Check not found");
    if (row.member_id !== memberId) throw new HttpError(403, "This check was made for someone else");
    if (row.expires_at < Date.now()) throw new HttpError(410, "This check has expired");
    return row;
  }

  async function newChallenge(env: Env) {
    const id = randomCode(20);
    const value = toBase64(randomBytes(32));
    const now = Date.now();
    await env.DB.batch([
      env.DB.prepare("DELETE FROM challenges WHERE expires_at < ?").bind(now),
      env.DB.prepare("INSERT INTO challenges (id, value, expires_at) VALUES (?, ?, ?)").bind(id, value, now + 5 * MINUTE),
    ]);
    return { challengeId: id, challenge: value };
  }

  /** Single use: the row is deleted as it is read. */
  async function takeChallenge(env: Env, id: string): Promise<string> {
    const row = await env.DB.prepare("DELETE FROM challenges WHERE id = ? RETURNING value, expires_at")
      .bind(id).first<{ value: string; expires_at: number }>();
    if (!row || row.expires_at < Date.now()) throw new HttpError(410, "Challenge expired, try again");
    return row.value;
  }

  async function enroll(env: Env, body: Record<string, unknown>) {
    const name = text(body.name, "name", 60);
    const keyId = text(body.keyId, "keyId", 64);
    const identityKey = text(body.identityPublicKey, "identityPublicKey", 100);
    const keyBytes = bytes(identityKey, "identityPublicKey", 100);
    if (keyBytes.length !== 65 || keyBytes[0] !== 4) throw new HttpError(400, "Invalid identityPublicKey");
    const attestation = bytes(body.attestation, "attestation", 20_000);
    const challenge = await takeChallenge(env, text(body.challengeId, "challengeId", 40));

    // The Face ID protected key and the name are inside the attested data, so they
    // cannot be swapped between the genuine app and this server.
    const clientDataHash = await sha256(utf8([challenge, identityKey, name].join("\n")));
    const { publicKey } = await verifyAttestation(config(env), { attestation, keyId, clientDataHash });

    const id = randomCode(20);
    const inserted = await env.DB.prepare(
      `INSERT INTO members (id, name, attest_key_id, attest_public_key, identity_public_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (attest_key_id) DO NOTHING`,
    ).bind(id, name, keyId, toBase64(publicKey), identityKey, Date.now()).run();
    if (!inserted.meta.changes) throw new HttpError(409, "This key is already enrolled");
    return { memberId: id, name };
  }

  /** Both signatures over the same bytes: Face ID protected key, then App Attest. */
  async function authenticate(env: Env, m: Member, body: Record<string, unknown>): Promise<string> {
    const payload = body.payload;
    if (typeof payload !== "string" || payload.length > 4000) throw new HttpError(400, "Invalid payload");
    const signature = text(body.identitySignature, "identitySignature", 200);
    const raw = bytes(signature, "identitySignature", 200);
    if (raw.length !== 64 || !(await verifyP256(fromBase64(m.identity_public_key), raw, utf8(payload)))) {
      throw new HttpError(401, "The Face ID signature is not valid for this person");
    }
    const { counter } = await verifyAssertion(config(env), {
      assertion: bytes(body.assertion, "assertion", 4000),
      clientData: utf8(`${payload}\n${signature}`),
      publicKey: fromBase64(m.attest_public_key),
    });
    const bumped = await env.DB.prepare("UPDATE members SET counter = ? WHERE id = ? AND counter < ?")
      .bind(counter, m.id, counter).run();
    if (!bumped.meta.changes) throw new HttpError(401, "Replayed assertion");
    return payload;
  }

  async function createCheck(env: Env, body: Record<string, unknown>) {
    const m = await member(env, text(body.memberId, "contact code", 40));
    const purpose = text(body.purpose, "purpose", 140);
    const id = randomCode(10);
    const verifierToken = toBase64(randomBytes(24));
    const now = Date.now();
    const pool: string[] = [...GESTURES];
    const gestures = [0, 1].map(() => pool.splice(randomInt(0, pool.length - 1), 1)[0]);
    await env.DB.batch([
      env.DB.prepare("DELETE FROM checks WHERE created_at < ?").bind(now - RETENTION),
      env.DB.prepare(
        `INSERT INTO checks (id, member_id, verifier_token_hash, purpose, nonce, gestures, prompt_delay_ms, created_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(id, m.id, await hash(verifierToken), purpose, toBase64(randomBytes(32)), JSON.stringify(gestures),
        randomInt(1000, 5000), now, now + OPEN_WINDOW),
    ]);
    return { checkId: id, verifierToken, expiresAt: now + OPEN_WINDOW };
  }

  async function startCheck(env: Env, id: string, memberId: string) {
    await liveCheck(env, id, memberId);
    // Gestures are revealed once. A second attempt needs a new check.
    const row = await env.DB.prepare(
      "UPDATE checks SET status = 'started', expires_at = ? WHERE id = ? AND status = 'pending' RETURNING *",
    ).bind(Date.now() + RUN_WINDOW, id).first<Check>();
    if (!row) throw new HttpError(409, "This check was already used. Ask for a new one");
    return {
      nonce: row.nonce, purpose: row.purpose, gestures: JSON.parse(row.gestures),
      promptDelayMs: row.prompt_delay_ms, expiresAt: row.expires_at,
    };
  }

  async function submitCheck(env: Env, id: string, body: Record<string, unknown>) {
    const m = await member(env, text(body.memberId, "memberId", 40));
    const row = await liveCheck(env, id, m.id);
    if (row.status !== "started") throw new HttpError(409, "This check is not running");
    const signed = await authenticate(env, m, body);

    let p: Payload;
    try { p = JSON.parse(signed); } catch { throw new HttpError(400, "Invalid payload"); }
    if (p?.v !== 1 || p.action !== "countersign" || p.checkId !== id || p.memberId !== m.id ||
        p.nonce !== row.nonce || p.purpose !== row.purpose) {
      throw new HttpError(400, "The signed data does not match this check");
    }
    const l = p.liveness;
    const reason =
      !l?.pulseBefore || !l.pulseAfter ? "No steady pulse was measured" :
      !l.faceContinuous ? "The face left the camera or a second face appeared" :
      JSON.stringify(l.gestures) !== row.gestures ? "The random gestures were not completed" : null;
    const status = reason ? "rejected" : "verified";
    const done = await env.DB.prepare(
      "UPDATE checks SET status = ?, reason = ?, resolved_at = ? WHERE id = ? AND status = 'started'",
    ).bind(status, reason, Date.now(), id).run();
    if (!done.meta.changes) throw new HttpError(409, "This check is not running");
    return { status, reason };
  }

  /** Unsigned on purpose: it can only turn a running check into a refusal, never into a success. */
  async function abortCheck(env: Env, id: string, memberId: string) {
    await liveCheck(env, id, memberId);
    const reason = "The live check was not completed";
    await env.DB.prepare(
      "UPDATE checks SET status = 'rejected', reason = ?, resolved_at = ? WHERE id = ? AND status = 'started'",
    ).bind(reason, Date.now(), id).run();
    return { status: "rejected", reason };
  }

  async function checkStatus(env: Env, id: string, token: string) {
    const row = await env.DB.prepare(
      "SELECT c.*, m.name FROM checks c JOIN members m ON m.id = c.member_id WHERE c.id = ?",
    ).bind(id).first<Check & { name: string }>();
    if (!row || !equal(utf8(await hash(token)), utf8(row.verifier_token_hash))) throw new HttpError(404, "Check not found");
    const open = row.status === "pending" || row.status === "started";
    return {
      status: open && row.expires_at < Date.now() ? "expired" : row.status,
      reason: row.reason, name: row.name, purpose: row.purpose, expiresAt: row.expires_at, resolvedAt: row.resolved_at,
    };
  }

  async function deleteMember(env: Env, id: string, body: Record<string, unknown>) {
    const m = await member(env, id);
    const p = JSON.parse(await authenticate(env, m, body));
    if (p?.action !== "delete" || p.memberId !== m.id) throw new HttpError(400, "The signed data does not match");
    await env.DB.batch([
      env.DB.prepare("DELETE FROM checks WHERE member_id = ?").bind(id),
      env.DB.prepare("DELETE FROM members WHERE id = ?").bind(id),
    ]);
    return { deleted: true };
  }

  async function route(request: Request, env: Env): Promise<unknown> {
    const url = new URL(request.url);
    const [, , resource, id, action] = url.pathname.split("/");
    if (request.method === "GET" && resource === "checks" && id && !action) {
      return checkStatus(env, id, request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "");
    }
    if (request.method !== "POST") throw new HttpError(404, "Not found");
    if (Number(request.headers.get("content-length") ?? 0) > 40_000) throw new HttpError(413, "Request too large");
    const body = await request.json<Record<string, unknown>>().catch(() => null);
    if (!body || typeof body !== "object") throw new HttpError(400, "Invalid JSON");

    if (resource === "challenges" && !id) return newChallenge(env);
    if (resource === "members" && !id) return enroll(env, body);
    if (resource === "members" && action === "delete") return deleteMember(env, id, body);
    if (resource === "contacts" && !id) {
      const m = await member(env, text(body.memberId, "contact code", 40));
      return { memberId: m.id, name: m.name, enrolledAt: m.created_at };
    }
    if (resource === "checks" && !id) return createCheck(env, body);
    if (resource === "checks" && action === "open") {
      const c = await liveCheck(env, id, text(body.memberId, "memberId", 40));
      if (c.status !== "pending") throw new HttpError(409, "This check was already used. Ask for a new one");
      return { checkId: c.id, purpose: c.purpose, expiresAt: c.expires_at };
    }
    if (resource === "checks" && action === "start") return startCheck(env, id, text(body.memberId, "memberId", 40));
    if (resource === "checks" && action === "abort") return abortCheck(env, id, text(body.memberId, "memberId", 40));
    if (resource === "checks" && action === "submit") return submitCheck(env, id, body);
    throw new HttpError(404, "Not found");
  }

  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      try {
        return json(await route(request, env));
      } catch (e) {
        if (e instanceof HttpError) return json({ error: e.message }, e.status);
        if (e instanceof AttestError) return json({ error: e.message }, 401);
        console.error(e);
        return json({ error: "Something went wrong on the server" }, 500);
      }
    },
  };
}
