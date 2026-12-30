#!/usr/bin/env node
// Makes a release key, lists finished packages, seals the list and checks it.
// For the release owner's own computer only. Products must never load this file.
// It uses no network. See docs/RELEASE_KEY.md.

import {
  createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey,
  generateKeyPairSync, randomBytes, scryptSync, sign,
} from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { APP_LIST_FILES, APP_TARGETS, describeAppPackages, verifyAppManifest, verifyAppPackageFolder } from '../src/app-packages.mjs';

const KEY_FORMAT = 'brightdesk-release-key-1';
const PUBLIC_FORMAT = 'brightdesk-release-public-key-1';
const KEY_NAME = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SHORTEST_PASSWORD = 12;
const LONGEST_DAYS = 90;
const DAY = 24 * 60 * 60 * 1000;
const SCRYPT = { N: 2 ** 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const SYNCED = /[\\/](?:Mobile Documents|CloudStorage|OneDrive[^\\/]*|Dropbox[^\\/]*|Google Drive|iCloud ?Drive)(?:[\\/]|$)/i;
export const FILES = Object.freeze({
  packages: 'brightdesk-packages.json',
  list: APP_LIST_FILES.list,
  seal: APP_LIST_FILES.signature,
});

const publicPem = key => createPublicKey(key).export({ type: 'spki', format: 'pem' });
export const fingerprint = pem => createHash('sha256')
  .update(createPublicKey(pem).export({ type: 'spki', format: 'der' }))
  .digest('hex').match(/.{4}/g).slice(0, 8).join(' ');
const lockWith = (password, salt) => scryptSync(password.normalize('NFC'), salt, 32, SCRYPT);
const boundTo = (keyId, publicKey) => Buffer.from(JSON.stringify([KEY_FORMAT, keyId, publicKey]));

function requireKeyName(keyId) {
  if (typeof keyId !== 'string' || !KEY_NAME.test(keyId)) {
    throw new Error('A key name uses small letters, numbers and dashes, such as brightdesk-main-2027');
  }
}

/** Make a key pair. The private half only ever leaves this function locked with the password. */
export function createReleaseKey({ keyId, password }) {
  requireKeyName(keyId);
  if (typeof password !== 'string' || [...password].length < SHORTEST_PASSWORD) {
    throw new Error(`The password needs at least ${SHORTEST_PASSWORD} characters`);
  }
  const { privateKey } = generateKeyPairSync('ed25519');
  const publicKey = publicPem(privateKey);
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', lockWith(password, salt), iv);
  cipher.setAAD(boundTo(keyId, publicKey));
  const data = Buffer.concat([cipher.update(privateKey.export({ type: 'pkcs8', format: 'der' })), cipher.final()]);
  const text = value => value.toString('base64');
  return {
    privateFile: { format: KEY_FORMAT, keyId, publicKey, salt: text(salt), iv: text(iv), tag: text(cipher.getAuthTag()), data: text(data) },
    publicFile: { format: PUBLIC_FORMAT, keyId, publicKey, fingerprint: fingerprint(publicKey) },
  };
}

export function unlockReleaseKey(file, password) {
  if (file?.format !== KEY_FORMAT) throw new Error('This is not a Brightdesk release key file');
  requireKeyName(file.keyId);
  const part = name => Buffer.from(String(file[name]), 'base64');
  const [salt, iv, tag] = ['salt', 'iv', 'tag'].map(part);
  if (salt.length !== 16 || iv.length !== 12 || tag.length !== 16) throw new Error('The key file is damaged');
  try {
    const decipher = createDecipheriv('aes-256-gcm', lockWith(password, salt), iv, { authTagLength: 16 });
    decipher.setAAD(boundTo(file.keyId, file.publicKey));
    decipher.setAuthTag(tag);
    const der = Buffer.concat([decipher.update(part('data')), decipher.final()]);
    return createPrivateKey({ key: der, type: 'pkcs8', format: 'der' });
  } catch {
    throw new Error('The password is wrong, or the key file is damaged');
  }
}

/** Seal a list of packages, then check the result the same way the products do. */
export function sealPackages({ resources, keyFile, password, sequence, days = LONGEST_DAYS, now = Date.now() }) {
  if (!Number.isInteger(days) || days < 1 || days > LONGEST_DAYS) throw new Error(`A seal lasts 1 to ${LONGEST_DAYS} days`);
  const key = unlockReleaseKey(keyFile, password);
  const { keyId } = keyFile;
  const manifestBytes = Buffer.from(`${JSON.stringify({
    schemaVersion: 1, keyId, sequence,
    issuedAt: new Date(now).toISOString(), expiresAt: new Date(now + days * DAY).toISOString(), resources,
  }, null, 2)}\n`);
  const signature = sign(null, manifestBytes, key).toString('base64');
  const checked = verifyAppManifest({ manifestBytes, signature, keyId, trustedKeys: new Map([[keyId, publicPem(key)]]), now });
  return { manifestBytes, signature, checked };
}

async function readJson(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`There is no file ${path}`);
    throw new Error(`${path} cannot be read`);
  }
}

async function replaceFiles(files) {
  const mark = `.${randomBytes(6).toString('hex')}.new`;
  try {
    for (const [path, content] of files) await writeFile(path + mark, content, { flag: 'wx' });
    for (const [path] of files) await rename(path + mark, path);
  } finally {
    for (const [path] of files) await rm(path + mark, { force: true });
  }
}

async function requirePrivatePlace(folder) {
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw new Error(`There is no folder ${folder}`);
  const place = await realpath(folder);
  if (SYNCED.test(place)) throw new Error('This folder is copied to the internet by a sync program. Use a USB stick');
  for (let at = place; ; at = dirname(at)) {
    if (existsSync(join(at, '.git'))) throw new Error('This folder belongs to a Git project, so the key could be uploaded. Use a USB stick');
    if (dirname(at) === at) return place;
  }
}

const releaseUrl = ({ target, version, fileName }) => {
  const name = target === 'to-do' ? 'To-Do' : target === 'suite' ? 'suite' : target[0].toUpperCase() + target.slice(1);
  return `https://github.com/conz20/Brightdesk-${name}/releases/download/v${version}/${fileName}`;
};

const COMMANDS = {
  async 'make-key'({ folder, options, ask, say }) {
    requireKeyName(options.name);
    const place = await requirePrivatePlace(folder);
    const paths = [`${options.name}.private.json`, `${options.name}.public.json`].map(name => join(place, name));
    for (const path of paths) if (existsSync(path)) throw new Error(`${path} already exists. A key is never replaced`);
    const password = await ask(`Choose a password (at least ${SHORTEST_PASSWORD} characters; nothing shows while you type): `);
    if (await ask('Type it again: ') !== password) throw new Error('The two passwords are different. No key was made');
    const { privateFile, publicFile } = createReleaseKey({ keyId: options.name, password });
    // Prove that the file can be opened before anyone relies on it.
    unlockReleaseKey(JSON.parse(JSON.stringify(privateFile)), password);
    await writeFile(paths[0], `${JSON.stringify(privateFile, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
    await writeFile(paths[1], `${JSON.stringify(publicFile, null, 2)}\n`, { flag: 'wx' });
    say(`Made the key ${options.name}.`);
    say(`  SECRET, keep it to yourself:  ${paths[0]}`);
    say(`  Safe to share:                ${paths[1]}`);
    say(`  Fingerprint:                  ${publicFile.fingerprint}`);
    say('Nobody can recover a lost key file or a forgotten password.');
  },

  async 'make-list'({ folder, options, say }) {
    const targets = options.apps ? options.apps.split(',').map(name => name.trim()) : [...APP_TARGETS];
    for (const target of targets) if (!APP_TARGETS.includes(target)) throw new Error(`Unknown app "${target}". Use: ${APP_TARGETS.join(', ')}`);
    const path = join(folder, FILES.packages);
    const belongs = ({ id }) => targets.includes(String(id).split('/')[1]);
    const kept = existsSync(path) ? (await readJson(path)).resources.filter(item => !belongs(item)) : [];
    const { resources } = await describeAppPackages({ directory: folder, version: options.version, releaseUrl });
    const found = resources.filter(belongs);
    if (found.length !== targets.length * 6) {
      const names = targets.filter(target => found.filter(({ id }) => id.startsWith(`app/${target}/`)).length !== 6);
      throw new Error(`Each app needs its six files of version ${options.version} in the folder. Not complete: ${names.join(', ')}`);
    }
    await replaceFiles([[path, `${JSON.stringify({ resources: [...kept, ...found] }, null, 2)}\n`]]);
    say(`Listed ${found.length} files of version ${options.version}${kept.length ? `, and kept ${kept.length} files of other apps` : ''}.`);
  },

  async seal({ folder, options, ask, say }) {
    if (!options.key) throw new Error('Say which key to use: --key <the .private.json file>');
    const { resources } = await readJson(join(folder, FILES.packages));
    const list = join(folder, FILES.list);
    let sequence = Number(options.number);
    if (existsSync(list)) {
      const last = (await readJson(list)).sequence;
      if (!Number.isSafeInteger(last) || last < 1) throw new Error(`${list} has no number`);
      if (options.number === undefined) sequence = last + 1;
      else if (!(sequence > last)) throw new Error(`The number must be higher than ${last}, the number of the last list`);
    } else if (options.number === undefined) {
      throw new Error('There is no earlier list in this folder. For the first list ever, add --number 1. Otherwise copy the last published list here first');
    }
    const keyFile = await readJson(options.key);
    const password = await ask(`Password for ${keyFile.keyId}: `);
    const days = options.days === undefined ? LONGEST_DAYS : Number(options.days);
    const { manifestBytes, signature, checked } = sealPackages({ resources, keyFile, password, sequence, days });
    await replaceFiles([[list, manifestBytes], [join(folder, FILES.seal), `${signature}\n`]]);
    say(`Sealed list number ${sequence}: ${checked.packages.length} files, with the key ${keyFile.keyId}.`);
    say(`Seal it again before ${checked.verified.manifest.expiresAt.slice(0, 10)}.`);
    if (keyFile.keyId.startsWith('practice')) say('This is a PRACTICE key. Do not publish this list.');
  },

  async check({ folder, options, say }) {
    if (!options.public) throw new Error('Say which public key to use: --public <the .public.json file>');
    const { format, keyId, publicKey } = await readJson(options.public);
    if (format !== PUBLIC_FORMAT) throw new Error('This is not a Brightdesk public key file');
    const { expired, packages } = await verifyAppPackageFolder({
      directory: folder, keyId, trustedKeys: new Map([[keyId, publicKey]]),
      manifestBytes: await readFile(join(folder, FILES.list)),
      signature: (await readFile(join(folder, FILES.seal), 'utf8')).trim(),
    });
    say(`The seal is right. Key: ${keyId}, fingerprint ${fingerprint(publicKey)}.`);
    const wrong = packages.filter(({ status }) => status !== 'verified');
    for (const { fileName, status } of wrong) say(`  ${status}: ${fileName}`);
    say(`${packages.length - wrong.length} of ${packages.length} files are right.`);
    if (expired) say('The seal has run out. Seal the list again.');
    if (wrong.length || expired) throw new Error('The check did not pass');
  },
};

const HELP = `Use one of these. <folder> is where the files are.
  make-key  <folder> --name brightdesk-main-2027
  make-list <folder> --version 0.1.0 [--apps pages,sheets]
  seal      <folder> --key <file.private.json> [--number 1] [--days 90]
  check     <folder> --public <file.public.json>`;

export async function run(args, { ask, say }) {
  const text = { type: 'string' };
  const { values: options, positionals: [command, folder, ...rest] } = parseArgs({
    args, allowPositionals: true,
    options: { name: text, version: text, apps: text, key: text, number: text, days: text, public: text },
  });
  if (!Object.hasOwn(COMMANDS, command ?? '') || !folder || rest.length) throw new Error(HELP);
  await COMMANDS[command]({ folder: resolve(folder), options, ask, say });
}

/** Ask for a password without showing it. It is never taken from the command line, where it would be kept in the history. */
function askHidden(question) {
  if (!process.stdin.isTTY) throw new Error('Type the password yourself in a terminal window. It cannot be passed in');
  return new Promise((done, fail) => {
    const silent = new Writable({ write: (_chunk, _encoding, next) => next() });
    const line = createInterface({ input: process.stdin, output: silent, terminal: true, historySize: 0 });
    let answered = false;
    // Typing is hidden from here on, so ask only now.
    process.stderr.write(question);
    line.question('', answer => {
      answered = true;
      line.close();
      done(answer);
    });
    line.on('close', () => {
      process.stderr.write('\n');
      if (!answered) fail(new Error('Stopped'));
    });
  });
}

if (process.argv[1] && await realpath(process.argv[1]).catch(() => '') === fileURLToPath(import.meta.url)) {
  run(process.argv.slice(2), { ask: askHidden, say: line => console.log(line) }).catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
