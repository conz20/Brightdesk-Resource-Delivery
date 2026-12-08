import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { verifySignedManifest } from '../src/signed-manifest.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const { publicKey: rsaPublicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const keyId = 'brightdesk-resource-key-2026';
const trustedKeys = new Map([[keyId, publicKey]]);
const allowedOrigins = ['https://resources.brightdesk.example'];
const now = Date.now();
const issuedAt = new Date(now - 60 * 60 * 1000).toISOString();
const expiresAt = new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString();
const resource = (overrides = {}) => ({
  id: 'en-AU-dictionary',
  version: '1.0.0',
  url: 'https://resources.brightdesk.example/language/en-AU.bin',
  path: 'language/en-AU.bin',
  size: 1234,
  sha256: 'a'.repeat(64),
  metadata: { language: { locale: 'en-AU' } },
  ...overrides,
});
const document = (overrides = {}) => ({
  schemaVersion: 1,
  keyId,
  sequence: 5,
  issuedAt,
  expiresAt,
  resources: [resource()],
  ...overrides,
});
const signed = (value = document()) => {
  const manifestBytes = Buffer.from(JSON.stringify(value));
  return {
    manifestBytes,
    signature: sign(null, manifestBytes, privateKey).toString('base64'),
    keyId,
    trustedKeys,
    allowedOrigins,
    now,
  };
};
const manifestDigest = (manifestBytes) => createHash('sha256').update(manifestBytes).digest('hex');

test('verifies Ed25519 signature and deeply freezes the validated manifest', () => {
  const verified = verifySignedManifest(signed());
  assert.equal(verified.keyId, keyId);
  assert.equal(verified.sequence, 5);
  assert.equal(verified.manifest.schemaVersion, 1);
  assert.equal(verified.manifest.resources[0].id, 'en-AU-dictionary');
  assert.equal(Object.isFrozen(verified.manifest), true);
  assert.equal(Object.isFrozen(verified.manifest.resources), true);
  assert.equal(Object.isFrozen(verified.manifest.resources[0].metadata.language), true);
});

test('rejects modified manifest bytes', () => {
  const input = signed();
  input.manifestBytes = Buffer.concat([input.manifestBytes, Buffer.from(' ')]);
  assert.throws(() => verifySignedManifest(input), /signature/i);
});

test('rejects unknown signing keys and malformed signatures', () => {
  assert.throws(() => verifySignedManifest({ ...signed(), keyId: 'unknown-key' }), /trusted key/i);
  assert.throws(() => verifySignedManifest({ ...signed(), signature: 'not-base64!' }), /base64/i);
});

test('accepts only Ed25519 public keys and rejects private key material', () => {
  assert.throws(() => verifySignedManifest({
    ...signed(),
    trustedKeys: new Map([[keyId, rsaPublicKey]]),
  }), /must be Ed25519/i);
  assert.throws(() => verifySignedManifest({
    ...signed(),
    trustedKeys: new Map([[keyId, privateKey]]),
  }), /valid public key/i);
});

test('rejects invalid UTF-8 even when the exact bytes have a valid signature', () => {
  const manifestBytes = Buffer.from([0xff, 0xfe, 0xff]);
  assert.throws(() => verifySignedManifest({
    ...signed(),
    manifestBytes,
    signature: sign(null, manifestBytes, privateKey).toString('base64'),
  }), /valid UTF-8/i);
});

test('rejects expired and not-yet-valid manifests', () => {
  assert.throws(() => verifySignedManifest(signed(document({
    expiresAt: new Date(now - 1000).toISOString(),
  }))), /expired/i);
  assert.throws(() => verifySignedManifest(signed(document({
    issuedAt: new Date(now + 6 * 60 * 1000).toISOString(),
  }))), /future/i);
});

test('rejects duplicate resource identifiers and case-insensitive install paths', () => {
  assert.throws(() => verifySignedManifest(signed(document({
    resources: [resource(), resource({ id: 'another-id' })],
  }))), /duplicate/i);
  assert.throws(() => verifySignedManifest(signed(document({
    resources: [resource(), resource({ id: 'another-id', path: 'LANGUAGE/EN-au.BIN' })],
  }))), /duplicate/i);
});

test('rejects resource IDs that differ only by Unicode normalization', () => {
  assert.throws(() => verifySignedManifest(signed(document({
    resources: [
      resource({ id: 'caf\u00e9-pack', path: 'one.bin' }),
      resource({ id: 'cafe\u0301-pack', path: 'two.bin' }),
    ],
  }))), /duplicate resource identifier/i);
});

test('rejects resources outside approved origins and above caller size limits', () => {
  assert.throws(() => verifySignedManifest(signed(document({
    resources: [resource({ url: 'https://other.example/resource.bin' })],
  }))), /approved origin/i);
  assert.throws(() => verifySignedManifest({ ...signed(), maxResourceBytes: 100 }), /size limit/i);
});

test('rejects unsupported schema versions and key identifier mismatches', () => {
  assert.throws(() => verifySignedManifest(signed(document({ schemaVersion: 2 })), ), /schema/i);
  assert.throws(() => verifySignedManifest(signed(document({ keyId: 'embedded-other-key' })), ), /key identifier/i);
});

test('rejects stale sequence numbers for rollback protection', () => {
  assert.throws(() => verifySignedManifest({ ...signed(), minimumSequence: 6 }), /older than the minimum/i);
});

test('accepts an identical manifest at the saved sequence for safe idempotent re-verification', () => {
  const input = signed();
  const digest = manifestDigest(input.manifestBytes);
  const verified = verifySignedManifest({
    ...input,
    minimumSequence: 5,
    minimumManifestSha256: digest,
  });
  assert.equal(verified.sequence, 5);
  assert.equal(verified.manifestSha256, digest);
});

test('rejects a different validly signed manifest that reuses the saved sequence', () => {
  const previouslyAccepted = signed();
  const previousDigest = manifestDigest(previouslyAccepted.manifestBytes);
  const reusedSequence = signed(document({
    resources: [resource({ version: '1.0.1' })],
  }));
  assert.throws(() => verifySignedManifest({
    ...reusedSequence,
    minimumSequence: 5,
    minimumManifestSha256: previousDigest,
  }), /same sequence/i);
});

test('rejects the saved sequence when its previously accepted digest is not supplied', () => {
  assert.throws(() => verifySignedManifest({
    ...signed(),
    minimumSequence: 5,
  }), /digest/i);
});

test('rejects unsupported and oversized manifest inputs', () => {
  assert.throws(() => verifySignedManifest({ ...signed(), maxManifestBytes: 10 }), /size limit/i);
  assert.throws(() => verifySignedManifest({ ...signed(), manifestBytes: {} }), /UTF-8 string/i);
});


test('rejects duplicate JSON object keys, including escaped spellings of the same key', () => {
  const original = signed();
  const duplicateJson = original.manifestBytes.toString('utf8').replace(
    '"sequence":5,',
    '"sequence":5,"\\u0073equence":5,',
  );
  const manifestBytes = Buffer.from(duplicateJson, 'utf8');
  const signature = sign(null, manifestBytes, privateKey).toString('base64');

  assert.throws(() => verifySignedManifest({
    ...original,
    manifestBytes,
    signature,
  }), /duplicate.*key/i);
});


test('rejects duplicate JSON object keys inside nested resource metadata', () => {
  const original = signed();
  const duplicateJson = original.manifestBytes.toString('utf8').replace(
    '"locale":"en-AU"',
    '"locale":"en-AU","\\u006cocale":"en-US"',
  );
  const manifestBytes = Buffer.from(duplicateJson, 'utf8');
  const signature = sign(null, manifestBytes, privateKey).toString('base64');

  assert.throws(() => verifySignedManifest({
    ...original,
    manifestBytes,
    signature,
  }), /duplicate.*key/i);
});


test('allows the same property names in separate resource objects', () => {
  const second = resource({
    id: 'fr-FR-dictionary',
    url: 'https://resources.brightdesk.example/language/fr-FR.bin',
    path: 'language/fr-FR.bin',
    metadata: { language: { locale: 'fr-FR' } },
  });
  const verified = verifySignedManifest(signed(document({
    resources: [resource(), second],
  })));

  assert.equal(verified.manifest.resources.length, 2);
});
