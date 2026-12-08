import { generateKeyPairSync, sign } from 'node:crypto';
import { verifySignedManifest } from '../../src/signed-manifest.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keyId = 'brightdesk-test-resource-key';
const trustedKeys = new Map([[keyId, publicKey]]);
const allowedOrigins = ['https://resources.brightdesk.example'];
const now = Date.parse('2026-11-29T12:00:00.000Z');

export function makeVerifiedManifest(resources, {
  sequence = 1,
  issuedAt = '2026-11-29T11:00:00.000Z',
  expiresAt = '2026-12-29T11:00:00.000Z',
  now: verificationTime = now,
} = {}) {
  const manifest = {
    schemaVersion: 1,
    keyId,
    sequence,
    issuedAt,
    expiresAt,
    resources,
  };
  const manifestBytes = Buffer.from(JSON.stringify(manifest), 'utf8');
  const signature = sign(null, manifestBytes, privateKey).toString('base64');
  return verifySignedManifest({
    manifestBytes,
    signature,
    keyId,
    trustedKeys,
    allowedOrigins,
    now: verificationTime,
  });
}
