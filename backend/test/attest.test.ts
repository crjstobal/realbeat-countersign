// Runs our verifier against the sample published in Apple's "Attestation Object Validation Guide".
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { APPLE_APP_ATTEST_ROOT } from "../src/apple-root.ts";
import { verifyAttestation } from "../src/attest.ts";
import { fromBase64, toBase64, utf8 } from "../src/bytes.ts";

const config = { appId: "1234567890.com.example.myapp", environment: "production" as const, rootPem: APPLE_APP_ATTEST_ROOT };
const input = {
  attestation: fromBase64(readFileSync(`${import.meta.dirname}/apple-sample.txt`, "utf8").trim()),
  keyId: "zgSY9YSD+7TaDXssY6WlOPVS1K3Lmk+pFhlcSWE+ZV0=",
  clientDataHash: utf8("example_server_challenge"), // Apple's sample appends the raw string
};
const options = { now: new Date("2026-04-21T12:00:00Z"), allowedCategories: [1] };

test("accepts Apple's official sample", async () => {
  const { publicKey } = await verifyAttestation(config, input, options);
  assert.equal(publicKey.length, 65);
  assert.ok(toBase64(publicKey).startsWith("BEMyVErPMj23"));
});

const rejects = (name: string, c: object, i: object, o: object, message: RegExp) =>
  test(name, () => assert.rejects(verifyAttestation({ ...config, ...c }, { ...input, ...i }, { ...options, ...o }), message));

rejects("rejects another challenge", {}, { clientDataHash: utf8("other") }, {}, /challenge/);
rejects("rejects another app", { appId: "1234567890.com.evil.app" }, {}, {}, /different app/);
rejects("rejects the other environment", { environment: "development" }, {}, {}, /environment/);
rejects("rejects an expired certificate", {}, {}, { now: new Date("2026-05-01") }, /validity/);
rejects("rejects another key id", {}, { keyId: toBase64(new Uint8Array(32)) }, {}, /Key id/);
rejects("rejects a disallowed channel", {}, {}, { allowedCategories: [2, 4] }, /channel/);
rejects("rejects garbage", {}, { attestation: utf8("nope") }, {}, /malformed|format/);
