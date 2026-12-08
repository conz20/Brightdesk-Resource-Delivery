import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { fingerprintResourceInventory } from '../src/resource-inventory-fingerprint.mjs';

test('fingerprints equivalent JSON inventories independently of object key insertion order', () => {
  const first = { schemaVersion: 1, manifestSequence: 2, resources: [{ id: 'font-ui', size: 10, path: 'fonts/ui.bin' }] };
  const second = { resources: [{ path: 'fonts/ui.bin', size: 10, id: 'font-ui' }], manifestSequence: 2, schemaVersion: 1 };
  assert.equal(fingerprintResourceInventory(first), fingerprintResourceInventory(second));
});

test('preserves array order and detects a change to inventory content', () => {
  const first = { resources: [{ id: 'a' }, { id: 'b' }] };
  const reordered = { resources: [{ id: 'b' }, { id: 'a' }] };
  assert.notEqual(fingerprintResourceInventory(first), fingerprintResourceInventory(reordered));
});

test('matches SHA-256 of canonical JSON content', () => {
  const inventory = { resources: [{ id: 'font-ui', size: 10 }] };
  const canonical = '{"resources":[{"id":"font-ui","size":10}]}';
  assert.equal(
    fingerprintResourceInventory(inventory),
    createHash('sha256').update(canonical).digest('hex'),
  );
});

test('rejects non-JSON data and cyclic values', () => {
  assert.throws(() => fingerprintResourceInventory({ invalid: undefined }), /JSON-compatible/i);
  const cyclic = {};
  cyclic.self = cyclic;
  assert.throws(() => fingerprintResourceInventory(cyclic), /cyclic/i);
});
