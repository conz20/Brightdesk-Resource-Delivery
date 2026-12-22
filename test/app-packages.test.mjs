import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, readdir, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  APP_TARGETS, PACKAGE_FORMATS, appPackageFileName, describeAppPackages, downloadAppPackage,
  planAppUpdates, verifyAppManifest, verifyAppPackageFolder,
} from '../src/app-packages.mjs';

const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const keyId = 'brightdesk-test-app-key';
const trustedKeys = new Map([[keyId, publicKey]]);
const DAY = 24 * 60 * 60 * 1000;
const STORAGE = 'https://release-assets.githubusercontent.com/file?signed=1';
const releaseUrl = ({ target, version, fileName }) =>
  `https://github.com/conz20/Brightdesk-${target}/releases/download/v${version}/${fileName}`;

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), 'brightdesk-apps-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
const wordsOf = fileName => `made-up package ${fileName}`;
async function fill(directory, version = '0.1.0') {
  for (const target of APP_TARGETS) {
    for (const format of PACKAGE_FORMATS) {
      const name = appPackageFileName(target, format, version);
      await writeFile(join(directory, name), wordsOf(name));
    }
  }
}
function signed(resources, { age = 0 } = {}) {
  const issued = Date.now() - 1000 - age;
  const manifestBytes = Buffer.from(JSON.stringify({
    schemaVersion: 1, keyId, sequence: 1, resources,
    issuedAt: new Date(issued).toISOString(), expiresAt: new Date(issued + 30 * DAY).toISOString(),
  }));
  return { manifestBytes, signature: sign(null, manifestBytes, privateKey).toString('base64'), keyId, trustedKeys };
}
function describe(target, format, version = '0.1.0') {
  const path = appPackageFileName(target, format, version);
  const words = wordsOf(path);
  return {
    id: `app/${target}/${format}`, version, path, url: releaseUrl({ target, version, fileName: path }),
    size: Buffer.byteLength(words), sha256: createHash('sha256').update(words).digest('hex'),
  };
}
const pagesDeb = describe('pages', 'deb');
const github = (words = wordsOf(pagesDeb.path), location = STORAGE) => {
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url);
    assert.equal(init.redirect, 'manual');
    return url.startsWith('https://github.com/')
      ? new Response(null, { status: 302, headers: { location } })
      : new Response(words);
  };
  return { asked, fetchImpl };
};

test('there are 66 packages: six for the Suite and for each of the ten applications', async t => {
  const directory = await folder(t);
  await fill(directory);
  const { resources, missing } = await describeAppPackages({ directory, version: '0.1.0', releaseUrl });
  assert.equal(resources.length, 66);
  assert.deepEqual(missing, []);
  const list = verifyAppManifest(signed(resources));
  assert.equal(list.packages.length, 66);
  assert.deepEqual(list.missing, []);
  assert.equal(new Set(list.packages.map(item => item.fileName)).size, 66);
});

test('file names are the ones the installer builder makes', () => {
  const names = target => PACKAGE_FORMATS.map(format => appPackageFileName(target, format, '0.1.0'));
  assert.deepEqual(names('to-do'), [
    'Brightdesk-To-Do-0.1.0-x64.exe', 'Brightdesk-To-Do-0.1.0-universal.dmg', 'Brightdesk-To-Do-0.1.0-universal.pkg',
    'Brightdesk-To-Do-0.1.0-universal.zip', 'brightdesk-to-do-0.1.0-x86_64.AppImage', 'brightdesk-to-do-0.1.0-amd64.deb',
  ]);
  assert.equal(appPackageFileName('suite', 'nsis', '0.1.0'), 'Brightdesk-Office-Suite-0.1.0-x64.exe');
  assert.throws(() => appPackageFileName('outlook', 'nsis', '0.1.0'), /Unknown Brightdesk application/);
  assert.throws(() => appPackageFileName('pages', 'msi', '0.1.0'), /Unknown package format/);
  assert.throws(() => appPackageFileName('pages', 'nsis', '../0.1.0'), /must look like/);
});

test('packages that are not there are named, and never invented', async t => {
  const directory = await folder(t);
  await fill(directory);
  await rm(join(directory, 'Brightdesk-Forms-0.1.0-universal.pkg'));
  const { resources, missing } = await describeAppPackages({ directory, version: '0.1.0', releaseUrl });
  assert.deepEqual(missing, ['Brightdesk-Forms-0.1.0-universal.pkg']);
  assert.deepEqual(verifyAppManifest(signed(resources)).missing, ['app/forms/pkg']);
});

test('a signed list may only name Brightdesk packages from Brightdesk releases on GitHub', () => {
  const wrong = [
    [{ id: 'app/outlook/deb' }, /Not a Brightdesk application package/],
    [{ path: 'other.deb' }, /Unexpected file name/],
    [{ url: `https://github.com/someone/Brightdesk-Pages/releases/download/v0.1.0/${pagesDeb.path}` }, /must come from a Brightdesk release/],
    [{ url: `https://github.com/conz20/Brightdesk-Pages/raw/main/${pagesDeb.path}` }, /must come from a Brightdesk release/],
    [{ url: `https://example.com/${pagesDeb.path}` }, /not an approved origin/],
  ];
  for (const [change, message] of wrong) {
    assert.throws(() => verifyAppManifest(signed([{ ...pagesDeb, ...change }])), message);
  }
  assert.throws(() => verifyAppManifest(signed([pagesDeb, describe('pages', 'nsis', '0.2.0')])), /different versions/);
  const list = signed([pagesDeb]);
  assert.throws(() => verifyAppManifest({ ...list, manifestBytes: Buffer.concat([list.manifestBytes, Buffer.from(' ')]) }), /signature verification failed/);
});

test('one application can be downloaded without the Suite, through GitHub\'s own redirect', async t => {
  const destination = await folder(t);
  const { asked, fetchImpl } = github();
  const list = verifyAppManifest(signed([pagesDeb]));
  const saved = await downloadAppPackage(list, pagesDeb.id, { destination, fetchImpl });
  assert.equal(saved.reused, false);
  assert.equal(await readFile(saved.path, 'utf8'), wordsOf(pagesDeb.path));
  assert.deepEqual(asked, [pagesDeb.url, STORAGE]);

  // The saved copy is used the next time, without a connection.
  const offline = async () => assert.fail('nothing should be fetched');
  assert.equal((await downloadAppPackage(list, pagesDeb.id, { destination, fetchImpl: offline })).reused, true);
  assert.deepEqual(await readdir(destination), [pagesDeb.path]);
});

test('a download that is sent elsewhere, twice, or changed on the way is refused and leaves nothing', async t => {
  const destination = await folder(t);
  const list = verifyAppManifest(signed([pagesDeb]));
  const get = fetchImpl => downloadAppPackage(list, pagesDeb.id, { destination, fetchImpl });
  for (const location of ['https://example.com/x', 'http://objects.githubusercontent.com/x', 'https://objects.githubusercontent.com.example.com/x', '/x', '']) {
    await assert.rejects(get(github(undefined, location).fetchImpl), /not approved/);
  }
  await assert.rejects(get(async () => new Response(null, { status: 302, headers: { location: STORAGE } })), /redirects are not permitted/);
  await assert.rejects(get(github(wordsOf(pagesDeb.path).replace('made', 'Made')).fetchImpl), /SHA-256 mismatch/);
  await assert.rejects(get(async () => { throw new Error('offline'); }), /offline/);
  assert.deepEqual(await readdir(destination), []);
});

test('a different file with the same name is kept, not replaced', async t => {
  const destination = await folder(t);
  await writeFile(join(destination, pagesDeb.path), 'mine');
  const list = verifyAppManifest(signed([pagesDeb]));
  await assert.rejects(downloadAppPackage(list, pagesDeb.id, { destination, fetchImpl: github().fetchImpl }), /damaged or different/);
  assert.equal(await readFile(join(destination, pagesDeb.path), 'utf8'), 'mine');
});

test('an AppImage can be started after the download', { skip: process.platform === 'win32' }, async t => {
  const destination = await folder(t);
  const image = describe('sheets', 'appimage');
  const list = verifyAppManifest(signed([image]));
  const { path } = await downloadAppPackage(list, image.id, { destination, fetchImpl: github(wordsOf(image.path)).fetchImpl });
  assert.equal((await stat(path)).mode & 0o777, 0o755);
});

test('only a list that was verified here and is still valid can start a download', async t => {
  const destination = await folder(t);
  const { fetchImpl } = github();
  assert.throws(() => verifyAppManifest(signed([pagesDeb], { age: 31 * DAY })), /expired/);
  const list = verifyAppManifest(signed([pagesDeb]));
  await assert.rejects(downloadAppPackage({ ...list, verified: { ...list.verified } }, pagesDeb.id, { destination, fetchImpl }), /verified, unexpired/);
  await assert.rejects(downloadAppPackage(list, 'app/sheets/deb', { destination, fetchImpl }), /has no package/);
});

test('saved packages are checked offline, also after the list has expired', async t => {
  const directory = await folder(t);
  await fill(directory);
  const { resources } = await describeAppPackages({ directory, version: '0.1.0', releaseUrl });
  await writeFile(join(directory, 'Brightdesk-Notes-0.1.0-x64.exe'), 'x'.repeat(wordsOf('Brightdesk-Notes-0.1.0-x64.exe').length));
  await rm(join(directory, 'Brightdesk-Lists-0.1.0-x64.exe'));
  const list = signed(resources, { age: 200 * DAY });
  const checked = await verifyAppPackageFolder({ directory, ...list });
  assert.equal(checked.expired, true);
  assert.deepEqual(
    checked.packages.filter(item => item.status !== 'verified').map(item => [item.id, item.status]),
    [['app/notes/nsis', 'damaged'], ['app/lists/nsis', 'missing']],
  );
  assert.equal((await verifyAppPackageFolder({ directory, ...signed(resources) })).expired, false);

  const forged = Buffer.from(list.manifestBytes.toString().replace('0.1.0', '0.1.1'));
  await assert.rejects(verifyAppPackageFolder({ directory, ...list, manifestBytes: forged }), /signature verification failed/);
  await assert.rejects(verifyAppPackageFolder({ directory, ...list, manifestBytes: Buffer.from('{') }), /signature verification failed/);
});

test('a link in place of a saved package is not followed', { skip: process.platform === 'win32' }, async t => {
  const directory = await folder(t);
  const file = join(directory, pagesDeb.path);
  await writeFile(file, wordsOf(pagesDeb.path));
  await rename(file, join(directory, 'elsewhere'));
  await symlink('elsewhere', file);
  const { packages } = await verifyAppPackageFolder({ directory, ...signed([pagesDeb]) });
  assert.equal(packages[0].status, 'unreadable');
});

test('updates go forward only, for the platform in use', () => {
  const list = verifyAppManifest(signed(['pages', 'sheets', 'decks', 'notes', 'suite'].flatMap(target => [describe(target, 'deb', '0.10.0'), describe(target, 'nsis', '0.10.0')])));
  const plan = planAppUpdates(list, { platform: 'linux', installed: { pages: '0.9.0', sheets: '0.10.0', decks: '1.0.0' } });
  assert.deepEqual(plan.map(({ target, action }) => [target, action]), [
    ['suite', 'install'], ['pages', 'update'], ['sheets', 'up-to-date'], ['decks', 'installed-is-newer'], ['notes', 'install'],
  ]);
  assert.ok(plan.every(item => item.packages.length === 1 && item.packages[0].format === 'deb'));
  assert.deepEqual(planAppUpdates(list, { platform: 'darwin' }), []);
  assert.throws(() => planAppUpdates(list, { platform: 'linux', installed: { pages: 'latest' } }), /must look like/);
});
