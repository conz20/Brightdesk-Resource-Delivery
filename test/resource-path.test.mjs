import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveResourcePath } from '../src/resource-manifest.mjs';

test('resolves valid resource paths when the destination is the filesystem root', () => {
  assert.equal(resolveResourcePath('/', 'tmp/brightdesk/resource.bin'), '/tmp/brightdesk/resource.bin');
});

test('rejects traversal outside the destination root', () => {
  assert.throws(() => resolveResourcePath('/tmp/brightdesk', '../outside.bin'), /escapes destination/i);
});

test('rejects a path that resolves to the destination directory itself', () => {
  assert.throws(() => resolveResourcePath('/tmp/brightdesk', '.'), /escapes destination/i);
});
