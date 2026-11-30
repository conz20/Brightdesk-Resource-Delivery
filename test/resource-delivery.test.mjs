import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validateResource, downloadResource } from '../src/index.mjs';

const bytes = Buffer.from('Brightdesk approved resource');
const sha256 = createHash('sha256').update(bytes).digest('hex');
const resource = (overrides = {}) => ({
  id: 'en-AU-dictionary',
  version: '1.0.0',
  url: 'https://resources.brightdesk.example/language/en-AU.bin',
  path: 'language/en-AU.bin',
  size: bytes.length,
  sha256,
  ...overrides,
});

test('accepts a complete resource from an explicitly approved HTTPS origin', () => {
  assert.deepEqual(validateResource(resource(), {
    allowedOrigins: ['https://resources.brightdesk.example'],
    maxBytes: 1024,
  }), resource());
});

test('rejects non-HTTPS and unapproved origins', () => {
  assert.throws(() => validateResource(resource({ url: 'http://resources.brightdesk.example/a' }), {
    allowedOrigins: ['https://resources.brightdesk.example'],
  }), /HTTPS/);
  assert.throws(() => validateResource(resource({ url: 'https://evil.example/a' }), {
    allowedOrigins: ['https://resources.brightdesk.example'],
  }), /approved origin/);
});

test('rejects unsafe paths, invalid hashes, and oversized resources', () => {
  const options = { allowedOrigins: ['https://resources.brightdesk.example'], maxBytes: 1024 };
  assert.throws(() => validateResource(resource({ path: '../outside.bin' }), options), /path/);
  assert.throws(() => validateResource(resource({ sha256: 'bad' }), options), /SHA-256/);
  assert.throws(() => validateResource(resource({ size: 2048 }), options), /size limit/);
});

test('downloads, verifies and atomically installs a resource', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    const result = await downloadResource(resource(), {
      destination: directory,
      allowedOrigins: ['https://resources.brightdesk.example'],
      maxBytes: 1024,
      fetchImpl: async () => new Response(bytes, { status: 200 }),
    });
    assert.equal(result.bytesWritten, bytes.length);
    assert.deepEqual(await readFile(join(directory, 'language/en-AU.bin')), bytes);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('does not install content with a mismatched checksum', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(resource({ sha256: '0'.repeat(64) }), {
      destination: directory,
      allowedOrigins: ['https://resources.brightdesk.example'],
      maxBytes: 1024,
      fetchImpl: async () => new Response(bytes, { status: 200 }),
    }), /SHA-256 mismatch/);
    await assert.rejects(readFile(join(directory, 'language/en-AU.bin')));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('honours cancellation before installation', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const controller = new AbortController();
  controller.abort();
  try {
    await assert.rejects(downloadResource(resource(), {
      destination: directory,
      allowedOrigins: ['https://resources.brightdesk.example'],
      maxBytes: 1024,
      fetchImpl: async () => new Response(bytes),
      signal: controller.signal,
    }), /abort/i);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
