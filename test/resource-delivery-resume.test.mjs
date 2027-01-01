import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { downloadResource, partialDownloadName } from '../src/resource-downloader.mjs';

const ORIGIN = 'https://downloads.brightdesk.example';
const bytes = randomBytes(3 * 1024 * 1024);
const sha256 = createHash('sha256').update(bytes).digest('hex');
const partial = partialDownloadName(sha256);
const resource = { id: 'test/file', version: '1.0.0', path: 'file.bin', url: `${ORIGIN}/file.bin`, size: bytes.length, sha256 };

/** A folder, and a server that can lose the connection after `cutAfter` bytes. `answer` may replace its reply. */
async function setUp(t, { ranges = true } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'resume-'));
  const asked = [];
  const site = { cutAfter: Infinity, answer: null };
  const fetchImpl = async (url, { headers, signal }) => {
    asked.push(headers.Range ?? 'all');
    const other = site.answer?.(headers);
    if (other) return other;
    const start = ranges && headers.Range ? Number(/^bytes=(\d+)-$/.exec(headers.Range)[1]) : 0;
    const body = bytes.subarray(start);
    let sent = 0;
    const stream = new ReadableStream({
      pull(controller) {
        if (signal?.aborted) return controller.error(signal.reason);
        if (sent >= site.cutAfter) return controller.error(new Error('connection lost'));
        const next = body.subarray(sent, Math.min(sent + 65536, site.cutAfter));
        if (next.length === 0) return controller.close();
        sent += next.length;
        controller.enqueue(next);
      },
    });
    return new Response(stream, {
      status: start ? 206 : 200,
      headers: {
        'content-length': String(body.length),
        ...(start && { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` }),
      },
    });
  };
  t.after(() => rm(folder, { recursive: true, force: true }));
  return {
    asked, folder, site,
    files: async () => (await readdir(folder)).sort(),
    get: options => downloadResource(resource, { destination: folder, allowedOrigins: [ORIGIN], fetchImpl, resume: true, ...options }),
  };
}

async function cutOff(setup, at = 1_000_000) {
  setup.site.cutAfter = at;
  await assert.rejects(setup.get(), /connection lost/);
  setup.site.cutAfter = Infinity;
}

test('a download that was cut off goes on where it stopped', async t => {
  const setup = await setUp(t);
  await cutOff(setup);
  assert.deepEqual(await setup.files(), [partial]);
  const progress = [];
  const result = await setup.get({ onProgress: ({ received }) => progress.push(received) });
  assert.deepEqual(setup.asked, ['all', 'bytes=1000000-']);
  assert.ok(progress[0] > 1_000_000, 'progress goes on too');
  assert.equal(progress.at(-1), bytes.length);
  assert.equal(result.bytesWritten, bytes.length);
  assert.deepEqual(await readFile(result.path), bytes);
  assert.deepEqual(await setup.files(), ['file.bin']);
});

test('it can be cut off more than once', async t => {
  const setup = await setUp(t);
  await cutOff(setup, 1_000_000);
  await cutOff(setup, 500_000);
  assert.deepEqual(await readFile((await setup.get()).path), bytes);
  assert.deepEqual(setup.asked, ['all', 'bytes=1000000-', 'bytes=1500000-']);
});

test('nothing is kept unless the caller asks for it', async t => {
  const setup = await setUp(t);
  setup.site.cutAfter = 1000;
  await assert.rejects(setup.get({ resume: undefined }), /connection lost/);
  assert.deepEqual(await setup.files(), []);
});

test('stopping keeps what was there, and a stop before the first byte keeps nothing', async t => {
  const setup = await setUp(t);
  const stop = new AbortController();
  await assert.rejects(setup.get({ signal: stop.signal, onProgress: () => stop.abort(new Error('stopped')) }), /stopped/);
  assert.deepEqual(await setup.files(), [partial]);
  await setup.get();
  assert.deepEqual(setup.asked, ['all', 'bytes=65536-']);

  const other = await setUp(t);
  other.site.answer = () => { throw new Error('offline'); };
  await assert.rejects(other.get(), /offline/);
  assert.deepEqual(await other.files(), []);
});

test('being offline or a busy server does not lose what was there', async t => {
  const setup = await setUp(t);
  await cutOff(setup);
  setup.site.answer = () => { throw new Error('offline'); };
  await assert.rejects(setup.get(), /offline/);
  setup.site.answer = () => new Response('busy', { status: 503 });
  await assert.rejects(setup.get(), /HTTP 503/);
  assert.deepEqual(await setup.files(), [partial]);
  setup.site.answer = null;
  assert.deepEqual(await readFile((await setup.get()).path), bytes);
});

test('a server that sends the whole file again is fine', async t => {
  const setup = await setUp(t, { ranges: false });
  await cutOff(setup);
  assert.deepEqual(await readFile((await setup.get()).path), bytes);
  assert.deepEqual(setup.asked, ['all', 'bytes=1000000-']);
});

test('changed bytes are found, thrown away, and the next try starts again', async t => {
  const setup = await setUp(t);
  await cutOff(setup);
  const changed = await readFile(join(setup.folder, partial));
  changed[5] ^= 1;
  await writeFile(join(setup.folder, partial), changed);
  await assert.rejects(setup.get(), /SHA-256 mismatch/);
  assert.deepEqual(await setup.files(), []);
  assert.deepEqual(await readFile((await setup.get()).path), bytes);
  assert.equal(setup.asked.at(-1), 'all');
});

for (const [what, answer, problem] of [
  ['another part of the file', () => new Response(bytes.subarray(5), { status: 206, headers: { 'content-range': `bytes 5-${bytes.length - 1}/${bytes.length}` } }), /content range/],
  ['a part without saying which', () => new Response(bytes.subarray(1_000_000), { status: 206 }), /content range/],
  ['a file of another size', () => new Response('x', { status: 206, headers: { 'content-range': 'bytes 1000000-1000000/1000001' } }), /content range/],
  ['that it cannot go on from there', () => new Response('', { status: 416 }), /HTTP 416/],
  ['too much', () => new Response(Buffer.concat([bytes.subarray(1_000_000), Buffer.from('extra')]), { status: 206, headers: { 'content-range': `bytes 1000000-${bytes.length - 1}/${bytes.length}` } }), /permitted size/],
]) {
  test(`a server that answers with ${what} is refused, and the next try starts again`, async t => {
    const setup = await setUp(t);
    await cutOff(setup);
    setup.site.answer = answer;
    await assert.rejects(setup.get(), problem);
    assert.deepEqual(await setup.files(), []);
    setup.site.answer = null;
    assert.deepEqual(await readFile((await setup.get()).path), bytes);
    assert.equal(setup.asked.at(-1), 'all');
  });
}

test('a part is refused when the whole file was asked for', async t => {
  const setup = await setUp(t);
  setup.site.answer = () => new Response(bytes, { status: 206, headers: { 'content-range': `bytes 0-${bytes.length - 1}/${bytes.length}` } });
  await assert.rejects(setup.get(), /HTTP 206/);
});

test('an unfinished file with an unusable size is not used', async t => {
  for (const content of [Buffer.alloc(0), bytes, Buffer.concat([bytes, bytes])]) {
    const setup = await setUp(t);
    await writeFile(join(setup.folder, partial), content);
    assert.deepEqual(await readFile((await setup.get()).path), bytes);
    assert.deepEqual([setup.asked, await setup.files()], [['all'], ['file.bin']]);
  }
});

test('the last missing byte can be fetched', async t => {
  const setup = await setUp(t);
  await writeFile(join(setup.folder, partial), bytes.subarray(0, -1));
  assert.deepEqual(await readFile((await setup.get()).path), bytes);
  assert.deepEqual(setup.asked, [`bytes=${bytes.length - 1}-`]);
});

test('a link in the place of the unfinished file is never followed', { skip: process.platform === 'win32' && 'Links need extra rights on Windows' }, async t => {
  const setup = await setUp(t);
  const elsewhere = await setUp(t);
  const victim = join(elsewhere.folder, 'mine.txt');
  await writeFile(victim, 'mine');
  await symlink(victim, join(setup.folder, partial));
  assert.deepEqual(await readFile((await setup.get()).path), bytes);
  assert.equal(await readFile(victim, 'utf8'), 'mine');
  assert.deepEqual(setup.asked, ['all']);
});

test('two downloads at once never share the unfinished file', async t => {
  const setup = await setUp(t);
  await cutOff(setup);
  const results = await Promise.allSettled([setup.get(), setup.get()]);
  assert.deepEqual(results.map(result => result.status).sort(), ['fulfilled', 'rejected']);
  assert.match(results.find(result => result.reason).reason.message, /already exists/);
  assert.deepEqual(setup.asked.slice(1).sort(), ['all', 'bytes=1000000-']);
  assert.deepEqual(await readFile(join(setup.folder, 'file.bin')), bytes);
});

test('it works over a real connection that breaks', async t => {
  const setup = await setUp(t);
  const ranges = [];
  let breakIt = true;
  const server = createServer((request, response) => {
    ranges.push(request.headers.range);
    const start = Number(/^bytes=(\d+)-$/.exec(request.headers.range ?? 'bytes=0-')[1]);
    response.writeHead(start ? 206 : 200, {
      'content-length': bytes.length - start,
      ...(start && { 'content-range': `bytes ${start}-${bytes.length - 1}/${bytes.length}` }),
    });
    if (!breakIt) return response.end(bytes.subarray(start));
    breakIt = false;
    response.write(bytes.subarray(0, 1_500_000), () => setTimeout(() => response.destroy(), 100));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const fetchImpl = (url, init) => fetch(`http://127.0.0.1:${server.address().port}/`, init);
  await assert.rejects(setup.get({ fetchImpl }));
  assert.deepEqual(await setup.files(), [partial]);
  assert.deepEqual(await readFile((await setup.get({ fetchImpl })).path), bytes);
  assert.equal(ranges[0], undefined);
  assert.match(ranges[1], /^bytes=[1-9]\d*-$/);
});
