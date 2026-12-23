import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as publicApi from '../src/index.mjs';
import { APP_TARGETS, PACKAGE_FORMATS, appPackageFileName, verifyAppManifest } from '../src/app-packages.mjs';
import { FILES, createReleaseKey, run, sealPackages, unlockReleaseKey } from '../tools/release-key.mjs';

// Every key here is a practice key, made for one test and deleted with its folder.
const practice = 'practice words only';
const NAME = 'practice-main';

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), 'brightdesk-release-key-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function use(args, answers = []) {
  const said = [];
  const left = [...answers];
  await run(args, {
    ask: async () => left.length ? left.shift() : assert.fail('nothing more should be asked'),
    say: line => said.push(line),
  });
  return said.join('\n');
}
async function fill(directory, version = '0.1.0', targets = APP_TARGETS) {
  for (const target of targets) {
    for (const format of PACKAGE_FORMATS) {
      const name = appPackageFileName(target, format, version);
      await writeFile(join(directory, name), `made-up package ${name}`);
    }
  }
}
const makeKey = (stick, name = NAME, answers = [practice, practice]) => use(['make-key', stick, '--name', name], answers);
const readList = async directory => JSON.parse(await readFile(join(directory, FILES.list), 'utf8'));

test('a release goes from a new key to a checked list of 66 files', async t => {
  const stick = await folder(t);
  const release = await folder(t);
  await fill(release);
  const made = await makeKey(stick);
  assert.match(made, /SECRET/);
  assert.ok(!made.includes(practice));
  assert.match(await use(['make-list', release, '--version', '0.1.0']), /Listed 66 files/);
  const sealed = await use(['seal', release, '--key', join(stick, `${NAME}.private.json`), '--number', '1'], [practice]);
  assert.match(sealed, /list number 1: 66 files/);
  assert.match(sealed, /PRACTICE key/);
  const check = ['check', release, '--public', join(stick, `${NAME}.public.json`)];
  assert.match(await use(check), /66 of 66 files are right/);

  // The products accept exactly the files that were written.
  const { keyId, publicKey } = JSON.parse(await readFile(join(stick, `${NAME}.public.json`), 'utf8'));
  const { packages, missing } = verifyAppManifest({
    manifestBytes: await readFile(join(release, FILES.list)),
    signature: (await readFile(join(release, FILES.seal), 'utf8')).trim(),
    keyId, trustedKeys: new Map([[keyId, publicKey]]),
  });
  assert.equal(packages.length, 66);
  assert.deepEqual(missing, []);
  assert.equal(packages.find(({ id }) => id === 'app/to-do/deb').resource.url,
    'https://github.com/conz20/Brightdesk-To-Do/releases/download/v0.1.0/brightdesk-to-do-0.1.0-amd64.deb');
  assert.match(packages.find(({ id }) => id === 'app/suite/nsis').resource.url, /conz20\/Brightdesk-suite\//);

  await writeFile(join(release, 'Brightdesk-Notes-0.1.0-x64.exe'), 'changed');
  await assert.rejects(use(check), /did not pass/);
});

test('the secret file holds no readable key and opens only with its password', async t => {
  const stick = await folder(t);
  await makeKey(stick);
  const path = join(stick, `${NAME}.private.json`);
  const text = await readFile(path, 'utf8');
  assert.doesNotMatch(text, /PRIVATE KEY/);
  const file = JSON.parse(text);
  const secret = unlockReleaseKey(file, practice).export({ type: 'pkcs8', format: 'der' });
  // The last 32 bytes are the secret itself.
  for (const form of ['base64', 'hex']) assert.ok(!text.includes(secret.subarray(-30).toString(form)));
  if (process.platform !== 'win32') assert.equal((await stat(path)).mode & 0o777, 0o600);

  assert.throws(() => unlockReleaseKey(file, `${practice}.`), /password is wrong/);
  assert.throws(() => unlockReleaseKey({ ...file, keyId: 'practice-other' }, practice), /password is wrong/);
  assert.throws(() => unlockReleaseKey({ ...file, tag: '' }, practice), /damaged/);
  assert.throws(() => unlockReleaseKey({}, practice), /not a Brightdesk release key/);
  const other = createReleaseKey({ keyId: NAME, password: practice });
  assert.notEqual(other.publicFile.fingerprint, JSON.parse(await readFile(join(stick, `${NAME}.public.json`), 'utf8')).fingerprint);
});

test('no key is made with a weak or mistyped password, or over another key', async t => {
  const stick = await folder(t);
  await assert.rejects(makeKey(stick, NAME, ['short', 'short']), /at least 12/);
  await assert.rejects(makeKey(stick, NAME, [practice, 'something else']), /different/);
  await assert.rejects(makeKey(stick, '../out'), /key name/);
  assert.deepEqual(await readdir(stick), []);
  await makeKey(stick);
  const before = await readFile(join(stick, `${NAME}.private.json`), 'utf8');
  await assert.rejects(makeKey(stick, NAME, []), /never replaced/);
  assert.equal(await readFile(join(stick, `${NAME}.private.json`), 'utf8'), before);
});

test('a key is not made where it could be uploaded', async t => {
  const base = await folder(t);
  await mkdir(join(base, 'project', '.git'), { recursive: true });
  await mkdir(join(base, 'project', 'inside'));
  await assert.rejects(makeKey(join(base, 'project', 'inside'), NAME, []), /Git project/);
  for (const name of ['Dropbox', 'OneDrive - Home']) {
    await mkdir(join(base, name, 'keys'), { recursive: true });
    await assert.rejects(makeKey(join(base, name, 'keys'), NAME, []), /sync program/);
  }
  await assert.rejects(makeKey(join(base, 'nowhere'), NAME, []), /There is no folder/);
});

test('each new list has a higher number, and the spare key can take over', async t => {
  const stick = await folder(t);
  const release = await folder(t);
  await fill(release, '0.1.0', ['pages']);
  await makeKey(stick);
  await makeKey(stick, 'practice-spare');
  await use(['make-list', release, '--version', '0.1.0', '--apps', 'pages']);
  const seal = (name, ...more) => use(['seal', release, '--key', join(stick, `${name}.private.json`), ...more], [practice]);
  await assert.rejects(seal(NAME), /no earlier list/);
  await seal(NAME, '--number', '1');
  await assert.rejects(seal(NAME, '--number', '1'), /higher than 1/);
  await seal('practice-spare');
  const list = await readList(release);
  assert.equal(list.sequence, 2);
  assert.equal(list.keyId, 'practice-spare');
  assert.match(await use(['check', release, '--public', join(stick, 'practice-spare.public.json')]), /6 of 6/);
  await assert.rejects(use(['check', release, '--public', join(stick, `${NAME}.public.json`)]), /signature verification failed/);
});

test('one app can get a new version while the others stay listed', async t => {
  const release = await folder(t);
  await fill(release, '0.1.0', ['pages', 'sheets']);
  await use(['make-list', release, '--version', '0.1.0', '--apps', 'pages,sheets']);
  await fill(release, '0.2.0', ['pages']);
  assert.match(await use(['make-list', release, '--version', '0.2.0', '--apps', 'pages']), /kept 6 files/);
  const { resources } = JSON.parse(await readFile(join(release, FILES.packages), 'utf8'));
  const versions = target => new Set(resources.filter(({ id }) => id.startsWith(`app/${target}/`)).map(({ version }) => version));
  assert.equal(resources.length, 12);
  assert.deepEqual([[...versions('pages')], [...versions('sheets')]], [['0.2.0'], ['0.1.0']]);

  await rm(join(release, 'Brightdesk-Pages-0.2.0-universal.pkg'));
  await assert.rejects(use(['make-list', release, '--version', '0.2.0', '--apps', 'pages']), /Not complete: pages/);
  await assert.rejects(use(['make-list', release, '--version', '0.2.0', '--apps', 'outlook']), /Unknown app/);
});

test('a wrong password or a bad list writes nothing', async t => {
  const stick = await folder(t);
  const release = await folder(t);
  await fill(release, '0.1.0', ['pages']);
  await makeKey(stick);
  await use(['make-list', release, '--version', '0.1.0', '--apps', 'pages']);
  const before = (await readdir(release)).sort();
  const seal = (password, ...more) => use(['seal', release, '--key', join(stick, `${NAME}.private.json`), '--number', '1', ...more], [password]);
  await assert.rejects(seal('not the password'), /password is wrong/);
  await assert.rejects(seal(practice, '--days', '91'), /1 to 90 days/);
  const path = join(release, FILES.packages);
  await writeFile(path, (await readFile(path, 'utf8')).replaceAll('github.com/conz20', 'github.com/someone'));
  await assert.rejects(seal(practice), /must come from a Brightdesk release/);
  assert.deepEqual((await readdir(release)).sort(), before);
});

test('a seal runs out, and the check says so', async t => {
  const stick = await folder(t);
  const release = await folder(t);
  await fill(release, '0.1.0', ['pages']);
  await makeKey(stick);
  await use(['make-list', release, '--version', '0.1.0', '--apps', 'pages']);
  const { manifestBytes, signature } = sealPackages({
    ...JSON.parse(await readFile(join(release, FILES.packages), 'utf8')),
    keyFile: JSON.parse(await readFile(join(stick, `${NAME}.private.json`), 'utf8')),
    password: practice, sequence: 1, now: Date.now() - 91 * 24 * 60 * 60 * 1000,
  });
  await writeFile(join(release, FILES.list), manifestBytes);
  await writeFile(join(release, FILES.seal), signature);
  await assert.rejects(use(['check', release, '--public', join(stick, `${NAME}.public.json`)]), /did not pass/);
});

test('products cannot load the tool, and a password cannot be passed in', async t => {
  const stick = await folder(t);
  for (const name of ['createReleaseKey', 'unlockReleaseKey', 'sealPackages']) assert.equal(publicApi[name], undefined);
  await assert.rejects(import('@brightdesk/resource-delivery/tools/release-key.mjs'), { code: 'ERR_PACKAGE_PATH_NOT_EXPORTED' });
  const tool = fileURLToPath(new URL('../tools/release-key.mjs', import.meta.url));
  const start = (...args) => spawnSync(process.execPath, [tool, ...args], { input: `${practice}\n${practice}\n`, encoding: 'utf8' });
  const piped = start('make-key', stick, '--name', NAME);
  assert.equal(piped.status, 1);
  assert.match(piped.stderr, /Type the password yourself/);
  assert.equal(start('make-key', stick, '--name', NAME, '--password', practice).status, 1);
  assert.match(start().stderr, /make-list/);
  assert.deepEqual(await readdir(stick), []);
});
