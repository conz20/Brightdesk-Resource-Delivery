import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as publicApi from '../src/index.mjs';
import { APP_LIST_FILES, appPackageFileName, downloadAppPackage, fetchAppManifest } from '../src/app-packages.mjs';
import { FILES, createReleaseKey, sealPackages } from '../tools/release-key.mjs';

// Practice keys, made for this run only. The lists are sealed by the real release key tool.
const password = 'practice words only';
const [main, spare, stranger] = ['practice-main', 'practice-spare', 'practice-stranger'].map(keyId => createReleaseKey({ keyId, password }));
const trustedKeys = new Map([main, spare].map(({ publicFile }) => [publicFile.keyId, publicFile.publicKey]));
const DAY = 24 * 60 * 60 * 1000;
const repository = 'Brightdesk-Resource-Delivery';
const RELEASES = `https://github.com/conz20/${repository}/releases`;
const LATEST = `${RELEASES}/latest/download/${APP_LIST_FILES.list}`;
const STORAGE = 'https://release-assets.githubusercontent.com';

const path = appPackageFileName('pages', 'deb', '0.1.0');
const resource = {
  id: 'app/pages/deb', version: '0.1.0', path, size: 4, sha256: '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
  url: `https://github.com/conz20/Brightdesk-Pages/releases/download/v0.1.0/${path}`,
};
function seal({ key = main, sequence = 1, ...more } = {}) {
  const { manifestBytes, signature } = sealPackages({ resources: [resource], keyFile: key.privateFile, password, sequence, ...more });
  return { [APP_LIST_FILES.list]: manifestBytes, [APP_LIST_FILES.signature]: `${signature}\n` };
}

/** Answers the way GitHub does: "latest" names a release, and each file is sent on to the file storage once. */
function github(releases, latest = Object.keys(releases)[0]) {
  const site = { asked: [], latest };
  site.fetchImpl = async (url, init) => {
    site.asked.push(url);
    assert.equal(init.redirect, 'manual');
    init.signal.throwIfAborted();
    const to = location => new Response(null, { status: 302, headers: { location } });
    if (url === LATEST) return site.latest ? to(`${RELEASES}/download/${site.latest}/${APP_LIST_FILES.list}`) : new Response('Not Found', { status: 404 });
    const [, tag, name] = /\/(v[^/]+)\/([^/]+)$/.exec(url);
    if (url.startsWith(RELEASES)) return to(`${STORAGE}/${tag}/${name}`);
    return releases[tag]?.[name] ? new Response(releases[tag][name]) : new Response('Not Found', { status: 404 });
  };
  return site;
}
const get = (site, more) => fetchAppManifest({ repository, trustedKeys, fetchImpl: site.fetchImpl, ...more });
const refused = pattern => error => error.code === 'LIST_REFUSED' && pattern.test(error.cause.message);

test('the newest sealed list is fetched, checked and ready for a download', async t => {
  assert.equal(publicApi.fetchAppManifest, fetchAppManifest);
  assert.deepEqual([FILES.list, FILES.seal], [APP_LIST_FILES.list, APP_LIST_FILES.signature]);
  const site = github({ 'v0.1.0': seal() });
  const list = await get(site);
  assert.deepEqual(list.packages.map(({ id }) => id), ['app/pages/deb']);
  assert.equal(list.sequence, 1);
  assert.deepEqual(site.asked, [
    LATEST,
    `${RELEASES}/download/v0.1.0/${APP_LIST_FILES.list}`, `${STORAGE}/v0.1.0/${APP_LIST_FILES.list}`,
    `${RELEASES}/download/v0.1.0/${APP_LIST_FILES.signature}`, `${STORAGE}/v0.1.0/${APP_LIST_FILES.signature}`,
  ]);

  const destination = await mkdtemp(join(tmpdir(), 'brightdesk-list-'));
  t.after(() => rm(destination, { recursive: true, force: true }));
  const saved = await downloadAppPackage(list, 'app/pages/deb', { destination, fetchImpl: async () => new Response('test') });
  assert.equal(saved.reused, false);
});

test('without a trusted key nothing is fetched at all', async () => {
  const site = github({ 'v0.1.0': seal() });
  await assert.rejects(get(site, { trustedKeys: new Map() }), { code: 'LIST_NOT_SET_UP' });
  for (const wrong of ['someone/else', 'Other-Repository', '../Brightdesk-Pages', undefined]) {
    await assert.rejects(get(site, { repository: wrong }), /repository name/);
  }
  assert.deepEqual(site.asked, []);
});

test('a release that has no list yet is not an error in the connection', async () => {
  await assert.rejects(get(github({}, null)), { code: 'LIST_NOT_PUBLISHED' });
});

test('the spare key works, and an unknown key does not', async () => {
  assert.equal((await get(github({ 'v0.1.0': seal({ key: spare }) }))).verified.keyId, 'practice-spare');
  await assert.rejects(get(github({ 'v0.1.0': seal({ key: stranger }) })), refused(/No trusted key/));
  // A stranger cannot pass off a list by writing the name of a trusted key in it.
  const forged = createReleaseKey({ keyId: 'practice-main', password });
  await assert.rejects(get(github({ 'v0.1.0': seal({ key: forged }) })), refused(/signature verification failed/));
});

test('a changed, expired or older list is refused', async () => {
  const good = seal();
  const changed = { ...good, [APP_LIST_FILES.list]: Buffer.from(good[APP_LIST_FILES.list].toString().replaceAll('0.1.0', '0.1.1')) };
  await assert.rejects(get(github({ 'v0.1.0': changed })), refused(/signature verification failed/));
  await assert.rejects(get(github({ 'v0.1.0': { ...good, [APP_LIST_FILES.list]: '<html>' } })), { code: 'LIST_REFUSED' });
  await assert.rejects(get(github({ 'v0.1.0': good }), { now: Date.now() + 91 * DAY }), refused(/expired/));

  const { sequence, manifestSha256 } = await get(github({ 'v0.2.0': seal({ sequence: 2 }) }));
  await assert.rejects(get(github({ 'v0.1.0': good }), { lastAccepted: { sequence, manifestSha256 } }), refused(/older/));
  await assert.rejects(get(github({ 'v0.2.0': seal({ sequence: 2, days: 30 }) }), { lastAccepted: { sequence, manifestSha256 } }), refused(/differs/));
});

test('the list and its signature come from one release, also when a new one appears in between', async () => {
  const site = github({ 'v0.1.0': seal(), 'v0.2.0': seal({ sequence: 2 }) });
  const { fetchImpl } = site;
  site.fetchImpl = async (url, init) => {
    const response = await fetchImpl(url, init);
    site.latest = 'v0.2.0';
    return response;
  };
  assert.equal((await get(site)).sequence, 1);
  assert.equal((await get(site)).sequence, 2);
});

test('an answer that leads elsewhere, is too large or is missing a file is not used', async () => {
  const good = seal();
  const asked = [];
  const answer = location => async url => {
    asked.push(url);
    return new Response(null, { status: 302, headers: { location } });
  };
  for (const location of [
    'https://example.com/brightdesk-list.json', `https://github.com/someone/${repository}/releases/download/v1/${APP_LIST_FILES.list}`,
    `https://github.com/conz2O/${repository}/releases/download/v1/${APP_LIST_FILES.list}`,
    `${RELEASES}/download/../../x/${APP_LIST_FILES.list}`, `${RELEASES}/download/v1/other.json`, `${RELEASES}/download/v1/${APP_LIST_FILES.list}?x=1`, '',
  ]) await assert.rejects(get({ fetchImpl: answer(location) }), { code: 'LIST_UNREACHABLE' });
  assert.ok(asked.every(url => url === LATEST), 'none of those addresses is visited');

  for (const files of [
    { [APP_LIST_FILES.list]: good[APP_LIST_FILES.list] },
    { ...good, [APP_LIST_FILES.list]: Buffer.alloc(1024 * 1024 + 1, 32) },
    { ...good, [APP_LIST_FILES.signature]: 'A'.repeat(1025) },
  ]) await assert.rejects(get(github({ 'v0.1.0': files })), { code: 'LIST_UNREACHABLE' });
});

test('no connection, then a connection again: the next try works without a restart', async () => {
  const site = github({ 'v0.1.0': seal() });
  let online = false;
  let tries = 0;
  const fetchImpl = async (url, init) => {
    tries += 1;
    if (!online) throw new TypeError('fetch failed');
    return site.fetchImpl(url, init);
  };
  await assert.rejects(get({ fetchImpl }), { code: 'LIST_UNREACHABLE' });
  assert.equal(tries, 1, 'it does not try again by itself');
  online = true;
  assert.equal((await get({ fetchImpl })).sequence, 1);
});

// A real server that goes quiet halfway, so the real fetch, its limit and its cancel are used.
async function quietServer(t) {
  const server = createServer((request, response) => {
    response.writeHead(200, { 'Content-Length': 1000 });
    response.write('{');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const site = github({ 'v0.1.0': seal() });
  return {
    fetchImpl: (url, init) => url.startsWith(STORAGE) ? fetch(`http://127.0.0.1:${server.address().port}/`, init) : site.fetchImpl(url, init),
  };
}

test('a connection that goes quiet halfway ends by itself', async t => {
  const started = Date.now();
  await assert.rejects(get(await quietServer(t), { timeoutMs: 300 }), { code: 'LIST_UNREACHABLE' });
  assert.ok(Date.now() - started < 10_000);
});

test('a person can cancel at any moment, and that is not reported as a fault', async t => {
  const reason = new Error('cancelled by the person');
  await assert.rejects(get(github({ 'v0.1.0': seal() }), { signal: AbortSignal.abort(reason) }), reason);
  const stop = new AbortController();
  setTimeout(() => stop.abort(reason), 200);
  await assert.rejects(get(await quietServer(t), { signal: stop.signal }), reason);
});
