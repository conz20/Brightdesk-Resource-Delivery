import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { validateResource, downloadResource } from '../src/index.mjs';

const payload = Buffer.from('Verified Brightdesk payload');
const digest = createHash('sha256').update(payload).digest('hex');
const allowedOrigins = ['https://resources.brightdesk.example'];
const descriptor = (overrides = {}) => ({
  id: 'example-resource',
  version: '1.0.0',
  url: 'https://resources.brightdesk.example/resources/example.bin',
  path: 'packs/example.bin',
  size: payload.length,
  sha256: digest,
  ...overrides,
});
const options = (destination, extra = {}) => ({
  destination,
  allowedOrigins,
  maxBytes: 1024,
  fetchImpl: async () => new Response(payload, { status: 200 }),
  ...extra,
});

test('rejects Windows drive and reserved device paths on every platform', () => {
  for (const path of ['C:/outside.bin', 'packs/CON', 'packs/NUL.txt', 'packs/trailing./file.bin', 'packs/bad:name.bin']) {
    assert.throws(() => validateResource(descriptor({ path }), { allowedOrigins }), /path/i, path);
  }
});

test('rejects redirects even when the redirect target is another HTTPS origin', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(null, {
        status: 302,
        headers: { location: 'https://attacker.example/payload.bin' },
      }),
    })), /redirect/i);
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('rejects non-success HTTP responses', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response('not found', { status: 404 }),
    })), /HTTP 404/);
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('rejects a response whose declared length differs from the manifest', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(payload, {
        status: 200,
        headers: { 'content-length': String(payload.length + 1) },
      }),
    })), /content length/);
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('rejects non-decimal Content-Length values instead of coercing them', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(payload, {
        status: 200,
        headers: { 'content-length': '0x' + payload.length.toString(16) },
      }),
    })), /content length/i);
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('rejects bodies larger or shorter than the manifest size', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(Buffer.concat([payload, Buffer.from('extra')]), { status: 200 }),
    })), /exceeds its permitted size/);
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(payload.subarray(0, payload.length - 1), { status: 200 }),
    })), /size does not match/);
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('reports monotonic progress and the declared total', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const progress = [];
  try {
    await downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(new ReadableStream({
        start(controller) {
          controller.enqueue(payload.subarray(0, 5));
          controller.enqueue(payload.subarray(5));
          controller.close();
        },
      }), { status: 200 }),
      onProgress: (value) => progress.push(value),
    }));
    assert.ok(progress.length >= 1);
    assert.equal(progress.at(-1).received, payload.length);
    assert.equal(progress.at(-1).total, payload.length);
    assert.ok(progress.every((value, index) => index === 0 || value.received >= progress[index - 1].received));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('rejects an existing symlink in the resource path', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-outside-'));
  try {
    await symlink(outside, join(destination, 'packs'), 'dir');
    await assert.rejects(downloadResource(descriptor(), options(destination)), /symlink|symbolic link/i);
    await assert.rejects(readFile(join(outside, 'example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('rejects a symlink at the final install target', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const outside = await mkdtemp(join(tmpdir(), 'brightdesk-outside-'));
  try {
    await mkdir(join(destination, 'packs'), { recursive: true });
    await symlink(join(outside, 'external.bin'), join(destination, 'packs/example.bin'));
    await assert.rejects(downloadResource(descriptor(), options(destination)), /symbolic link/i);
    await assert.rejects(readFile(join(outside, 'external.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});

test('does not replace a directory at the final install target', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await mkdir(join(destination, 'packs/example.bin'), { recursive: true });
    await assert.rejects(downloadResource(descriptor(), options(destination)), /not a regular file/i);
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});



test('requires a complete HTTP 200 response rather than accepting partial content', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => new Response(payload, { status: 206 }),
    })), /HTTP 206.*200/i);
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('requests identity encoding and rejects encoded response bodies', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  let requestHeaders;
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async (_url, init) => {
        requestHeaders = init.headers;
        return new Response(payload, {
          status: 200,
          headers: { 'content-encoding': 'gzip' },
        });
      },
    })), /content-encoding|encoded response/i);
    assert.equal(requestHeaders['Accept-Encoding'], 'identity');
    await assert.rejects(readFile(join(destination, 'packs/example.bin')));
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('does not overwrite an existing regular file', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const target = join(destination, 'packs/example.bin');
  const original = Buffer.from('keep the existing file');
  let fetched = false;
  try {
    await mkdir(join(destination, 'packs'), { recursive: true });
    await writeFile(target, original);
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => {
        fetched = true;
        return new Response(payload, { status: 200 });
      },
    })), /already exists|refus.*replace/i);
    assert.equal(fetched, false);
    assert.deepEqual(await readFile(target), original);
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});

test('does not overwrite a file created at the destination while the download is in progress', async () => {
  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-resource-'));
  const target = join(destination, 'packs/example.bin');
  const original = Buffer.from('concurrent destination file');
  try {
    await assert.rejects(downloadResource(descriptor(), options(destination, {
      fetchImpl: async () => {
        await mkdir(join(destination, 'packs'), { recursive: true });
        await writeFile(target, original);
        return new Response(payload, { status: 200 });
      },
    })), /already exists|EEXIST|refus.*replace/i);
    assert.deepEqual(await readFile(target), original);
    assert.deepEqual(await readdir(join(destination, 'packs')), ['example.bin']);
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
});
