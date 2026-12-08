import test from 'node:test';
import assert from 'node:assert/strict';
import { parse, resolve } from 'node:path';
import { resolveResourcePath } from '../src/resource-manifest.mjs';

test('resolves valid resource paths when the destination is the filesystem root', () => {
  const filesystemRoot = parse(process.cwd()).root;
  assert.equal(
    resolveResourcePath(filesystemRoot, 'tmp/brightdesk/resource.bin'),
    resolve(filesystemRoot, 'tmp', 'brightdesk', 'resource.bin'),
  );
});

test('rejects traversal outside the destination root', () => {
  assert.throws(() => resolveResourcePath('/tmp/brightdesk', '../outside.bin'), /escapes destination/i);
});

test('rejects a path that resolves to the destination directory itself', () => {
  assert.throws(() => resolveResourcePath('/tmp/brightdesk', '.'), /escapes destination/i);
});

test('rejects the reserved installer staging-marker path', async () => {
  const { validateResource } = await import('../src/resource-manifest.mjs');
  assert.throws(() => validateResource({
    id: 'marker-path',
    version: '1.0.0',
    url: 'https://resources.brightdesk.example/marker.bin',
    path: '.brightdesk-stage.json/child.bin',
    size: 1,
    sha256: 'a'.repeat(64),
  }, {
    allowedOrigins: ['https://resources.brightdesk.example'],
    maxBytes: 10,
  }), /reserved/i);
});
