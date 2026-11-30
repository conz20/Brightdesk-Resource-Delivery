import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { downloadResource } from '../src/index.mjs';

const payload = Buffer.from('Abort a partially received Brightdesk resource');
const resource = {
  id: 'abort-test',
  version: '1.0.0',
  url: 'https://resources.brightdesk.example/resources/abort.bin',
  path: 'language/abort.bin',
  size: payload.length,
  sha256: createHash('sha256').update(payload).digest('hex'),
};
const allowedOrigins = ['https://resources.brightdesk.example'];

test('cancels during streaming and removes the partial temporary file', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const controller = new AbortController();
  try {
    await assert.rejects(downloadResource(resource, {
      destination,
      allowedOrigins,
      maxBytes: 1024,
      signal: controller.signal,
      fetchImpl: async () => new Response(new ReadableStream({
        start(stream) {
          stream.enqueue(payload.subarray(0, 8));
          stream.enqueue(payload.subarray(8));
          stream.close();
        },
      }), { status: 200 }),
      onProgress() {
        controller.abort(new Error('Download aborted during stream'));
      },
    }), /aborted/i);
    assert.deepEqual(await readdir(join(destination, 'language')), []);
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});
