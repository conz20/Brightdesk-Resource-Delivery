import test from 'node:test';
import assert from 'node:assert/strict';
import { planResourceUpdate } from '../src/resource-update-plan.mjs';

const origin = 'https://resources.brightdesk.example';
const descriptor = (id, overrides = {}) => ({
  id,
  version: '1.0.0',
  url: `${origin}/${id}.bin`,
  path: `resources/${id}.bin`,
  size: 4,
  sha256: 'a'.repeat(64),
  ...overrides,
});
const currentState = {
  sequence: 10,
  manifestSha256: '1'.repeat(64),
  resources: [
    descriptor('same'),
    descriptor('change', { version: '1.0.0', sha256: 'b'.repeat(64) }),
    descriptor('retired'),
  ],
};
const verifiedManifest = {
  sequence: 11,
  manifestSha256: '2'.repeat(64),
  manifest: {
    resources: [
      descriptor('same'),
      descriptor('change', { version: '1.1.0', sha256: 'c'.repeat(64) }),
      descriptor('new'),
    ],
  },
};
const options = { allowedOrigins: [origin], maxResourceBytes: 1024 };

test('creates a deterministic plan for additions, changes, unchanged resources and removal candidates', () => {
  const plan = planResourceUpdate(currentState, verifiedManifest, options);
  assert.deepEqual(plan.install.map(item => item.id), ['new']);
  assert.deepEqual(plan.update.map(item => item.id), ['change']);
  assert.deepEqual(plan.unchanged.map(item => item.id), ['same']);
  assert.deepEqual(plan.removalCandidates.map(item => item.id), ['retired']);
  assert.equal(plan.sequence, 11);
  assert.equal(Object.isFrozen(plan), true);
  assert.equal(Object.isFrozen(plan.install), true);
});

test('does not automatically remove resources missing from the new manifest', () => {
  const plan = planResourceUpdate(currentState, verifiedManifest, options);
  assert.deepEqual(plan.removalCandidates.map(item => item.id), ['retired']);
  assert.equal(plan.remove.length, 0);
});

test('rejects a manifest sequence older than the saved state', () => {
  assert.throws(() => planResourceUpdate(currentState, {
    ...verifiedManifest,
    sequence: 9,
  }, options), /rollback|older/i);
});

test('rejects a different digest reusing the saved manifest sequence', () => {
  assert.throws(() => planResourceUpdate(currentState, {
    ...verifiedManifest,
    sequence: 10,
  }, options), /same sequence|digest/i);
});

test('allows idempotent planning at the same sequence only for the same digest', () => {
  const plan = planResourceUpdate(currentState, {
    ...verifiedManifest,
    sequence: 10,
    manifestSha256: currentState.manifestSha256,
  }, options);
  assert.equal(plan.sequence, 10);
});

test('rejects duplicate current identifiers and duplicate target paths', () => {
  assert.throws(() => planResourceUpdate({
    ...currentState,
    resources: [descriptor('duplicate'), descriptor('DUPLICATE')],
  }, verifiedManifest, options), /duplicate/i);
  assert.throws(() => planResourceUpdate(currentState, {
    ...verifiedManifest,
    manifest: { resources: [descriptor('one'), descriptor('two', { path: 'resources/one.bin' })] },
  }, options), /duplicate|conflict/i);
});

test('rejects descriptors whose origin is not approved', () => {
  assert.throws(() => planResourceUpdate(currentState, {
    ...verifiedManifest,
    manifest: { resources: [descriptor('new', { url: 'https://unapproved.example/new.bin' })] },
  }, options), /approved origin/i);
});
