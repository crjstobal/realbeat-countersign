// Full protocol against the real Workers runtime and D1, with simulated iPhones.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash, createPrivateKey, generateKeyPairSync, type KeyObject, sign } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { encode } from "cborg";

const APP_ID = "TESTTEAM01.com.example.realbeat";
const PORT = 8799;
const BASE = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(join(tmpdir(), "realbeat-"));
const sha = (...parts: (Buffer | string)[]) => {
  const h = createHash("sha256");
  for (const p of parts) h.update(p);
  return h.digest();
};
const openssl = (...args: string[]) => execFileSync("openssl", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });

function makeCa(name: string) {
  openssl("req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-384", "-nodes", "-days", "2", "-subj", `/CN=${name} root`,
    "-keyout", `${name}-root.key`, "-out", `${name}-root.pem`);
  openssl("req", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:P-384", "-nodes", "-subj", `/CN=${name} CA`,
    "-keyout", `${name}-ca.key`, "-out", `${name}-ca.csr`);
  writeFileSync(join(dir, "ca.ext"), "basicConstraints=critical,CA:TRUE,pathlen:0\n");
  openssl("x509", "-req", "-in", `${name}-ca.csr`, "-CA", `${name}-root.pem`, "-CAkey", `${name}-root.key`, "-days", "2",
    "-extfile", "ca.ext", "-out", `${name}-ca.pem`);
}

const point = (k: KeyObject) => (k.export({ format: "der", type: "spki" }) as Buffer).subarray(-65);
const pemToDer = (file: string) => Buffer.from(readFileSync(join(dir, file), "utf8").replace(/-----.*-----|\s/g, ""), "base64");

async function api(path: string, body?: object, token?: string) {
  const r = await fetch(`${BASE}/api/${path}`, {
    method: body ? "POST" : "GET",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body && JSON.stringify(body),
  });
  return { status: r.status, body: (await r.json()) as any };
}

class Phone {
  attest = generateKeyPairSync("ec", { namedCurve: "P-256" });
  identity = generateKeyPairSync("ec", { namedCurve: "P-256" });
  counter = 0;
  memberId = "";
  name: string; ca: string; appId: string;
  constructor(name: string, ca = "good", appId = APP_ID) { this.name = name; this.ca = ca; this.appId = appId; }

  authData(attested: boolean) {
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(attested ? 0 : ++this.counter);
    const head = Buffer.concat([sha(this.appId), Buffer.from([0x40]), counter]);
    const ext = Buffer.from(encode({ apple_validation_category_01: Buffer.from([3, 0, 0, 0]) }));
    if (!attested) return Buffer.concat([head, ext]);
    const pub = point(this.attest.publicKey);
    const cose = encode(new Map<number, unknown>([[1, 2], [3, -7], [-1, 1], [-2, pub.subarray(1, 33)], [-3, pub.subarray(33)]]));
    return Buffer.concat([head, Buffer.from("appattestdevelop"), Buffer.from([0, 32]), sha(pub), cose, ext]);
  }

  async enroll(tamperName?: string) {
    const { challengeId, challenge } = (await api("challenges", {})).body;
    const identityPublicKey = point(this.identity.publicKey).toString("base64");
    const authData = this.authData(true);
    const nonce = sha(authData, sha([challenge, identityPublicKey, this.name].join("\n")));
    writeFileSync(join(dir, "leaf.key"), this.attest.privateKey.export({ format: "pem", type: "pkcs8" }));
    writeFileSync(join(dir, "leaf.ext"), `basicConstraints=critical,CA:FALSE\n1.2.840.113635.100.8.2=DER:3024a1220420${nonce.toString("hex")}\n`);
    openssl("req", "-new", "-key", "leaf.key", "-subj", "/CN=leaf", "-out", "leaf.csr");
    openssl("x509", "-req", "-in", "leaf.csr", "-CA", `${this.ca}-ca.pem`, "-CAkey", `${this.ca}-ca.key`, "-days", "1",
      "-extfile", "leaf.ext", "-out", "leaf.pem");
    const attestation = Buffer.from(encode({
      fmt: "apple-appattest", authData,
      attStmt: { x5c: [pemToDer("leaf.pem"), pemToDer(`${this.ca}-ca.pem`)], receipt: Buffer.alloc(4) },
    })).toString("base64");
    const body = { challengeId, name: tamperName ?? this.name, identityPublicKey, attestation, keyId: sha(point(this.attest.publicKey)).toString("base64") };
    const res = await api("members", body);
    this.memberId = res.body.memberId;
    return { ...res, sent: body };
  }

  signed(payload: object, identity = this.identity.privateKey) {
    const text = JSON.stringify(payload);
    const identitySignature = sign("sha256", Buffer.from(text), { key: identity, dsaEncoding: "ieee-p1363" }).toString("base64");
    const authenticatorData = this.authData(false);
    const nonce = sha(authenticatorData, sha(`${text}\n${identitySignature}`));
    const assertion = Buffer.from(encode({ signature: sign("sha256", nonce, this.attest.privateKey), authenticatorData })).toString("base64");
    return { memberId: this.memberId, payload: text, identitySignature, assertion };
  }
}

const liveness = (gestures: string[]) => ({ pulseBefore: true, pulseAfter: true, faceContinuous: true, gestures });

async function started(phone: Phone, purpose = "Approve transfer of €25,000") {
  const c = (await api("checks", { memberId: phone.memberId, purpose })).body;
  const s = (await api(`checks/${c.checkId}/start`, { memberId: phone.memberId })).body;
  const payload = { v: 1, action: "countersign", checkId: c.checkId, memberId: phone.memberId, nonce: s.nonce, purpose: s.purpose, liveness: liveness(s.gestures) };
  return { c, s, payload, status: () => api(`checks/${c.checkId}`, undefined, c.verifierToken) };
}

const tests: [string, () => Promise<void>][] = [];
const it = (name: string, fn: () => Promise<void>) => tests.push([name, fn]);

const boss = new Phone("Dana Reyes");
const scammer = new Phone("Dana Reyes"); // genuine app, genuine phone, lying about the name

it("enrolls a genuine phone", async () => assert.equal((await boss.enroll()).status, 200));
it("rejects a phone whose certificate is not from the trusted root", async () => {
  const r = await new Phone("x", "evil").enroll();
  assert.equal(r.status, 401); assert.match(r.body.error, /not issued/);
});
it("rejects a modified app (other app id)", async () => assert.match((await new Phone("x", "good", "EVIL.app").enroll()).body.error, /different app/));
it("rejects a name changed in transit", async () => assert.match((await new Phone("x").enroll("CEO")).body.error, /challenge/));
it("rejects a reused enrollment challenge", async () => {
  const r = await new Phone("y").enroll();
  assert.equal((await api("members", r.sent)).status, 410);
});
it("verifies the enrolled person", async () => {
  const t = await started(boss);
  assert.equal((await t.status()).body.status, "started");
  const r = await api(`checks/${t.c.checkId}/submit`, boss.signed(t.payload));
  assert.deepEqual(r.body, { status: "verified", reason: null });
  const s = (await t.status()).body;
  assert.equal(s.status, "verified"); assert.equal(s.name, "Dana Reyes");
});
it("stops a live human scammer: their phone cannot answer the boss's check", async () => {
  await scammer.enroll();
  const t = await started(boss);
  assert.equal((await api(`checks/${t.c.checkId}/open`, { memberId: scammer.memberId })).status, 403);
  // Even claiming the boss's member id, the signatures do not match the enrolled keys
  const forged = scammer.signed(t.payload);
  assert.equal((await api(`checks/${t.c.checkId}/submit`, { ...forged, memberId: boss.memberId })).status, 401);
  assert.equal((await t.status()).body.status, "started");
});
it("rejects the boss's phone without the boss's Face ID key", async () => {
  const t = await started(boss);
  const r = await api(`checks/${t.c.checkId}/submit`, boss.signed(t.payload, scammer.identity.privateKey));
  assert.match(r.body.error, /Face ID/);
});
it("rejects a replayed answer", async () => {
  const a = await started(boss), b = await started(boss);
  const answer = boss.signed(a.payload);
  assert.equal((await api(`checks/${a.c.checkId}/submit`, answer)).status, 200);
  assert.equal((await api(`checks/${a.c.checkId}/submit`, answer)).status, 409);
  assert.match((await api(`checks/${b.c.checkId}/submit`, answer)).body.error, /Replayed/);
});
it("rejects a changed purpose", async () => {
  const t = await started(boss);
  assert.equal((await api(`checks/${t.c.checkId}/submit`, boss.signed({ ...t.payload, purpose: "Say hi" }))).status, 400);
});
it("marks missing pulse or wrong gestures as rejected", async () => {
  const a = await started(boss);
  await api(`checks/${a.c.checkId}/submit`, boss.signed({ ...a.payload, liveness: { ...a.payload.liveness, pulseAfter: false } }));
  assert.match((await a.status()).body.reason, /pulse/);
  const b = await started(boss);
  await api(`checks/${b.c.checkId}/submit`, boss.signed({ ...b.payload, liveness: liveness([]) }));
  assert.match((await b.status()).body.reason, /gestures/);
});
it("reveals gestures only once, and status only to the verifier", async () => {
  const t = await started(boss);
  assert.equal((await api(`checks/${t.c.checkId}/start`, { memberId: boss.memberId })).status, 409);
  assert.equal((await api(`checks/${t.c.checkId}`, undefined, "wrong")).status, 404);
});
it("can abort a running check but never undo a verified one", async () => {
  const a = await started(boss);
  assert.equal((await api(`checks/${a.c.checkId}/abort`, { memberId: scammer.memberId })).status, 403);
  await api(`checks/${a.c.checkId}/abort`, { memberId: boss.memberId });
  assert.equal((await a.status()).body.status, "rejected");
  assert.equal((await api(`checks/${a.c.checkId}/submit`, boss.signed(a.payload))).status, 409);
  const b = await started(boss);
  await api(`checks/${b.c.checkId}/submit`, boss.signed(b.payload));
  await api(`checks/${b.c.checkId}/abort`, { memberId: boss.memberId });
  assert.equal((await b.status()).body.status, "verified");
});
it("deletes everything on request, only with both signatures", async () => {
  const p = { action: "delete", memberId: boss.memberId };
  assert.equal((await api(`members/${boss.memberId}/delete`, { ...scammer.signed(p) })).status, 401);
  assert.equal((await api(`members/${boss.memberId}/delete`, boss.signed(p))).status, 200);
  assert.equal((await api("contacts", { memberId: boss.memberId })).status, 404);
});
it("answers bad input with 4xx", async () => {
  assert.equal((await api("checks", { memberId: 5 })).status, 400);
  assert.equal((await api("nope", {})).status, 404);
  assert.equal((await api(`members/${scammer.memberId}/delete`, { payload: "{}", identitySignature: "!!", assertion: "" })).status, 400);
});

makeCa("good"); makeCa("evil");
const config = join(process.cwd(), "wrangler.e2e.json");
writeFileSync(config, JSON.stringify({
  name: "realbeat-e2e", main: "test/worker.ts", compatibility_date: "2026-12-17", compatibility_flags: ["nodejs_compat"],
  d1_databases: [{ binding: "DB", database_name: "e2e", database_id: "e2e", migrations_dir: "migrations" }],
  vars: { APPLE_APP_ID: APP_ID, APP_ATTEST_ENV: "development", TEST_ROOT_PEM: readFileSync(join(dir, "good-root.pem")).toString("base64") },
}));
const state = join(dir, "state");
const env = { ...process.env, WRANGLER_SEND_METRICS: "false", CI: "1" };
let server: ReturnType<typeof spawn> | undefined;
let failed = 0;
try {
  execFileSync("node_modules/.bin/wrangler", ["d1", "migrations", "apply", "DB", "--local", "-c", config, "--persist-to", state], { env, stdio: "pipe" });
  server = spawn("node_modules/.bin/wrangler", ["dev", "-c", config, "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", state], { env, stdio: "pipe", detached: true });
  let log = "";
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; ; i++) {
    if (await fetch(`${BASE}/api/x`).then(() => true, () => false)) break;
    if (i > 100) throw new Error(`Worker did not start\n${log}`);
    await new Promise((r) => setTimeout(r, 300));
  }
  for (const [name, fn] of tests) {
    try { await fn(); console.log(`ok    ${name}`); } catch (e) { failed++; console.log(`FAIL  ${name}\n`, e); }
  }
  if (failed) console.log(log.slice(-3000));
} finally {
  if (server?.pid) process.kill(-server.pid);
  rmSync(config, { force: true });
  rmSync(dir, { recursive: true, force: true });
}
console.log(failed ? `${failed} failed` : `all ${tests.length} passed`);
process.exit(failed ? 1 : 0);
