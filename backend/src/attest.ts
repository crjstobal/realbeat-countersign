// Server-side App Attest validation, following Apple's
// "Validating apps that connect to your server".
import { X509Certificate } from "node:crypto";
import { decode, decodeFirst } from "cborg";
import { type Bytes, concat, equal, fromBase64, sha256, utf8 } from "./bytes.ts";

export class AttestError extends Error {}

export interface AttestConfig {
  appId: string; // TEAMID.bundle.id
  environment: "development" | "production";
  rootPem: string;
}

// 1 = OS binary, 2 = TestFlight, 3 = development signed, 4 = App Store, 5 = ad hoc / enterprise
const ALLOWED_CATEGORIES = { development: [3], production: [2, 4] };

const AAGUID = {
  development: utf8("appattestdevelop"),
  production: concat(utf8("appattest"), new Uint8Array(7)),
};

// Extension 1.2.840.113635.100.8.2 wrapping SEQUENCE { [1] { OCTET STRING (32 bytes) } }
const NONCE_EXTENSION = Uint8Array.from([
  0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x63, 0x64, 0x08, 0x02,
  0x04, 0x26, 0x30, 0x24, 0xa1, 0x22, 0x04, 0x20,
]);

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new AttestError(message);
}

function indexOf(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

function readCounter(authData: Uint8Array): number {
  return new DataView(authData.buffer, authData.byteOffset, authData.byteLength).getUint32(33);
}

/** `apple_validation_category_01` only exists on recent iOS versions: enforced when present. */
function checkCategory(extensions: unknown, allowed: number[]) {
  if (extensions === undefined) return;
  const raw = (extensions as Record<string, unknown>)?.["apple_validation_category_01"];
  if (raw === undefined) return;
  const category = raw instanceof Uint8Array ? raw[0] : raw;
  check(allowed.includes(category as number), `App signed for a disallowed channel (category ${category})`);
}

function guard<T>(what: string, fn: () => T): T {
  try { return fn(); } catch (e) {
    if (e instanceof AttestError) throw e;
    throw new AttestError(`${what} is malformed`);
  }
}

export async function verifyAttestation(
  config: AttestConfig,
  input: { attestation: Bytes; keyId: string; clientDataHash: Bytes },
  options: { now?: Date; allowedCategories?: number[] } = {},
): Promise<{ publicKey: Bytes }> {
  const now = options.now ?? new Date();
  const { fmt, attStmt, authData } = guard("Attestation", () => decode(input.attestation)) as {
    fmt: string; attStmt: { x5c: Uint8Array[] }; authData: Uint8Array;
  };
  check(fmt === "apple-appattest", "Unexpected attestation format");
  check(attStmt?.x5c?.length === 2, "Unexpected certificate chain length");
  check(authData instanceof Uint8Array && authData.length > 87, "Authenticator data too short");

  // 1. Certificate chain up to the pinned Apple root
  const [leaf, intermediate, root] = guard("Certificate", () => [
    new X509Certificate(attStmt.x5c[0]),
    new X509Certificate(attStmt.x5c[1]),
    new X509Certificate(config.rootPem),
  ]);
  for (const cert of [leaf, intermediate]) {
    check(new Date(cert.validFrom) <= now && now <= new Date(cert.validTo), "Certificate outside its validity period");
  }
  check(intermediate.ca && !leaf.ca, "Bad certificate roles");
  check(intermediate.checkIssued(root) && intermediate.verify(root.publicKey), "Intermediate not issued by Apple");
  check(leaf.checkIssued(intermediate) && leaf.verify(intermediate.publicKey), "Leaf not issued by Apple's CA");

  // 2-4. Nonce binds this attestation to our challenge
  const nonce = await sha256(concat(authData, input.clientDataHash));
  const der = attStmt.x5c[0];
  const at = indexOf(der, NONCE_EXTENSION);
  check(at >= 0, "Nonce extension missing");
  const start = at + NONCE_EXTENSION.length;
  check(equal(der.subarray(start, start + 32), nonce), "Attestation does not match the challenge");

  // 5. Key id is the hash of the attested public key (uncompressed point, last 65 bytes of the SPKI)
  const spki = new Uint8Array(leaf.publicKey.export({ format: "der", type: "spki" }) as Uint8Array);
  const publicKey = spki.slice(-65);
  check(publicKey[0] === 4, "Unexpected public key format");
  const keyId = guard("Key id", () => fromBase64(input.keyId));
  check(equal(await sha256(publicKey), keyId), "Key id mismatch");

  // 6-9. Authenticator data
  check(equal(authData.subarray(0, 32), await sha256(utf8(config.appId))), "Attestation is for a different app");
  check(readCounter(authData) === 0, "Attestation counter is not zero");
  check(equal(authData.subarray(37, 53), AAGUID[config.environment]), "Wrong App Attest environment");
  check(authData[53] === 0 && authData[54] === 32, "Bad credential id length");
  check(equal(authData.subarray(55, 87), keyId), "Credential id mismatch");

  // 10. Distribution channel
  const extensions = guard("Authenticator data", () => {
    const [, rest] = decodeFirst(authData.subarray(87), { useMaps: true });
    return rest.length ? decode(rest) : undefined;
  });
  checkCategory(extensions, options.allowedCategories ?? ALLOWED_CATEGORIES[config.environment]);
  return { publicKey };
}

/** Returns the new counter. The caller must store it atomically and reject non-increasing values. */
export async function verifyAssertion(
  config: AttestConfig,
  input: { assertion: Bytes; clientData: Bytes; publicKey: Bytes },
): Promise<{ counter: number }> {
  const { signature, authenticatorData } = guard("Assertion", () => decode(input.assertion)) as {
    signature: Uint8Array; authenticatorData: Uint8Array;
  };
  check(signature instanceof Uint8Array && authenticatorData instanceof Uint8Array, "Assertion is malformed");
  check(authenticatorData.length >= 37, "Authenticator data too short");
  const nonce = await sha256(concat(authenticatorData, await sha256(input.clientData)));
  const raw = guard("Signature", () => derToRaw(signature));
  check(await verifyP256(input.publicKey, raw, nonce), "Invalid App Attest signature");
  check(equal(authenticatorData.subarray(0, 32), await sha256(utf8(config.appId))), "Assertion is for a different app");
  if (authenticatorData.length > 37) {
    const extensions = guard("Authenticator data", () => decode(authenticatorData.subarray(37)));
    checkCategory(extensions, ALLOWED_CATEGORIES[config.environment]);
  }
  return { counter: readCounter(authenticatorData) };
}

/** ECDSA P-256 with SHA-256. `signature` is raw r||s. */
export async function verifyP256(publicKey: Bytes, signature: Bytes, message: Bytes): Promise<boolean> {
  const key = await crypto.subtle.importKey("raw", publicKey, { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
  return crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, signature, message);
}

function derToRaw(der: Uint8Array): Bytes {
  check(der[0] === 0x30 && der[1] === der.length - 2, "Bad signature encoding");
  const out = new Uint8Array(64);
  let pos = 2;
  for (const end of [32, 64]) {
    check(der[pos] === 0x02, "Bad signature encoding");
    const length = der[pos + 1];
    let int = der.subarray(pos + 2, pos + 2 + length);
    pos += 2 + length;
    while (int.length > 32 && int[0] === 0) int = int.subarray(1);
    check(int.length > 0 && int.length <= 32, "Bad signature encoding");
    out.set(int, end - int.length);
  }
  check(pos === der.length, "Bad signature encoding");
  return out;
}
