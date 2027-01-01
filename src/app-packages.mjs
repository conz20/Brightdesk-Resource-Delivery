import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { downloadResource } from './resource-downloader.mjs';
import { isVerifiedManifest, verifySignedManifest } from './signed-manifest.mjs';

export { partialDownloadName } from './resource-downloader.mjs';

// The desktop packages of the Suite and the ten applications: which files exist,
// how to get one from GitHub, and how to check saved ones without a connection.
// Nothing here runs an installer. The package's own installer does that.

const NAMES = {
  suite: 'Office-Suite',
  pages: 'Pages',
  sheets: 'Sheets',
  decks: 'Decks',
  notes: 'Notes',
  database: 'Database',
  forms: 'Forms',
  lists: 'Lists',
  planner: 'Planner',
  'to-do': 'To-Do',
  workspace: 'Workspace',
};
// The endings electron-builder gives to 64-bit files differ by format on Linux.
const FORMATS = {
  nsis: { platform: 'win32', ending: 'x64.exe' },
  dmg: { platform: 'darwin', ending: 'universal.dmg' },
  pkg: { platform: 'darwin', ending: 'universal.pkg' },
  zip: { platform: 'darwin', ending: 'universal.zip' },
  appimage: { platform: 'linux', ending: 'x86_64.AppImage' },
  deb: { platform: 'linux', ending: 'amd64.deb' },
};
export const APP_TARGETS = Object.freeze(Object.keys(NAMES));
export const PACKAGE_FORMATS = Object.freeze(Object.keys(FORMATS));

const RELEASE_ORIGIN = 'https://github.com';
const RELEASE_URL = /^https:\/\/github\.com\/conz20\/Brightdesk-[A-Za-z-]+\/releases\/download\/[A-Za-z0-9._-]+\/([^/]+)$/;
// GitHub answers a release download with one redirect to its file storage.
const FILE_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const LARGEST_PACKAGE = 2 * 1024 ** 3;
const VERSION = /^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/;

function requireVersion(version) {
  if (typeof version !== 'string' || !VERSION.test(version)) {
    throw new TypeError('An application version must look like 0.1.0');
  }
}

export function appPackageFileName(target, format, version) {
  if (!Object.hasOwn(NAMES, target)) throw new TypeError(`Unknown Brightdesk application: ${target}`);
  if (!Object.hasOwn(FORMATS, format)) throw new TypeError(`Unknown package format: ${format}`);
  requireVersion(version);
  const { platform, ending } = FORMATS[format];
  const name = platform === 'linux' ? `brightdesk-${NAMES[target].toLowerCase()}` : `Brightdesk-${NAMES[target]}`;
  return `${name}-${version}-${ending}`;
}

const everyPackage = APP_TARGETS.flatMap(target => PACKAGE_FORMATS.map(format => ({ id: `app/${target}/${format}`, target, format })));

async function hashFile(path, expectedSize, signal) {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error('An application package must be a regular file, not a link or folder');
  if (expectedSize !== undefined && info.size !== expectedSize) return { size: info.size, sha256: null };
  const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const hash = createHash('sha256');
    for await (const chunk of file.createReadStream({ autoClose: false, signal })) hash.update(chunk);
    return { size: info.size, sha256: hash.digest('hex') };
  } finally {
    await file.close();
  }
}

/**
 * For release building: describe the finished packages in a folder. The result
 * goes into a manifest that is signed elsewhere; no key is ever used here.
 */
export async function describeAppPackages({ directory, version, releaseUrl, signal }) {
  requireVersion(version);
  const resources = [];
  const missing = [];
  for (const { id, target, format } of everyPackage) {
    const path = appPackageFileName(target, format, version);
    let found;
    try {
      found = await hashFile(join(directory, path), undefined, signal);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missing.push(path);
      continue;
    }
    const resource = { id, version, url: releaseUrl({ target, format, version, fileName: path }), path, ...found };
    readPackage(resource);
    resources.push(resource);
  }
  return { resources, missing };
}

function readPackage(resource) {
  const entry = everyPackage.find(({ id }) => id === resource.id);
  if (!entry) throw new Error(`Not a Brightdesk application package: ${resource.id}`);
  const fileName = appPackageFileName(entry.target, entry.format, resource.version);
  if (resource.path !== fileName) throw new Error(`Unexpected file name for ${resource.id}: ${resource.path}`);
  if (RELEASE_URL.exec(resource.url)?.[1] !== fileName) {
    throw new Error(`${resource.id} must come from a Brightdesk release on GitHub`);
  }
  return Object.freeze({ ...entry, platform: FORMATS[entry.format].platform, version: resource.version, fileName, size: resource.size, sha256: resource.sha256, resource });
}

function readPackages(verified) {
  const packages = verified.manifest.resources.map(readPackage);
  const versions = new Map();
  for (const { target, version } of packages) {
    if ((versions.get(target) ?? version) !== version) throw new Error(`The packages of ${target} have different versions`);
    versions.set(target, version);
  }
  const present = new Set(packages.map(({ id }) => id));
  return {
    packages: Object.freeze(packages),
    missing: Object.freeze(everyPackage.filter(({ id }) => !present.has(id)).map(({ id }) => id)),
  };
}

/** Verify a signed list of application packages. Takes the options of verifySignedManifest. */
export function verifyAppManifest(options) {
  const verified = verifySignedManifest({ ...options, allowedOrigins: [RELEASE_ORIGIN], maxResourceBytes: LARGEST_PACKAGE });
  return Object.freeze({ verified, sequence: verified.sequence, manifestSha256: verified.manifestSha256, ...readPackages(verified) });
}

/** Say for each application on this platform whether it can be installed or updated. It never suggests an older version. */
export function planAppUpdates(appManifest, { platform, installed = {} }) {
  const numbers = version => {
    requireVersion(version);
    return version.split('.').map(Number);
  };
  return APP_TARGETS.flatMap(target => {
    const packages = appManifest.packages.filter(item => item.target === target && item.platform === platform);
    if (!packages.length) return [];
    const { version } = packages[0];
    const current = Object.hasOwn(installed, target) ? installed[target] : null;
    let action = 'install';
    if (current !== null) {
      const now = numbers(current);
      const difference = numbers(version).map((part, at) => part - now[at]).find(part => part !== 0) ?? 0;
      action = difference > 0 ? 'update' : difference < 0 ? 'installed-is-newer' : 'up-to-date';
    }
    return [{ target, action, installed: current, version, packages }];
  });
}

const followToFileStorage = fetchImpl => async (url, init) => {
  const response = await fetchImpl(url, init);
  if (response.status < 300 || response.status >= 400) return response;
  await response.body?.cancel().catch(() => {});
  const location = response.headers.get('location');
  const next = location && URL.canParse(location) ? new URL(location) : null;
  if (next?.protocol !== 'https:' || !FILE_HOSTS.has(next.host) || next.username || next.password) {
    throw new Error('The download was sent to an address that is not approved');
  }
  // A second redirect is refused by the downloader.
  return fetchImpl(next.href, init);
};

/** The sealed list of a release, and the file with its signature. tools/release-key.mjs makes both. */
export const APP_LIST_FILES = Object.freeze({ list: 'brightdesk-list.json', signature: 'brightdesk-list.json.sig' });
const REPOSITORY = /^Brightdesk-[A-Za-z-]+$/;
const LARGEST_LIST = 1024 * 1024;
const LARGEST_SIGNATURE = 1024;

const listError = (code, message, cause) => Object.assign(new Error(message, { cause }), { code });

async function fetchSmallFile(fetchImpl, url, init, maxBytes) {
  const response = await fetchImpl(url, init);
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`GitHub answered with HTTP ${response.status}`);
  }
  const chunks = [];
  let size = 0;
  // Leaving the loop early also stops the download.
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('The file is larger than it can be');
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

/** GitHub answers "latest" with the address in the newest release. Both files must come from that one release. */
async function findListUrl(fetchImpl, repository, init) {
  const releases = `${RELEASE_ORIGIN}/conz20/${repository}/releases`;
  const response = await fetchImpl(`${releases}/latest/download/${APP_LIST_FILES.list}`, init);
  await response.body?.cancel().catch(() => {});
  if (response.status === 404) throw listError('LIST_NOT_PUBLISHED', 'No list of Brightdesk applications has been published yet');
  const location = response.headers.get('location') ?? '';
  const tag = location.startsWith(`${releases}/download/`) && location.endsWith(`/${APP_LIST_FILES.list}`)
    ? location.slice(`${releases}/download/`.length, -`/${APP_LIST_FILES.list}`.length) : '';
  if (response.status !== 302 || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(tag)) throw new Error('GitHub did not name a release');
  return location;
}

/**
 * Get the newest sealed list from the releases of a Brightdesk repository and
 * verify it. Pass the sequence and manifestSha256 of the last accepted list as
 * `lastAccepted`, and save those of the result. `error.code` says what happened:
 * LIST_NOT_SET_UP (no trusted key, so nothing was fetched), LIST_NOT_PUBLISHED,
 * LIST_UNREACHABLE (offline, too slow or an unusable answer) or LIST_REFUSED
 * (wrong signature, expired, or older than the last accepted list).
 */
export async function fetchAppManifest(options = {}) {
  const { repository, trustedKeys, lastAccepted = null, fetchImpl = globalThis.fetch, signal, timeoutMs = 15_000, now = Date.now() } = options;
  if (typeof repository !== 'string' || !REPOSITORY.test(repository)) throw new TypeError('A Brightdesk repository name is required');
  if (!(trustedKeys instanceof Map)) throw new TypeError('Trusted signing keys must be supplied as a Map');
  if (!trustedKeys.size) throw listError('LIST_NOT_SET_UP', 'No key is trusted yet, so no list can be checked');
  signal?.throwIfAborted();

  const limit = AbortSignal.timeout(timeoutMs);
  const init = {
    method: 'GET', redirect: 'manual', headers: { 'Accept-Encoding': 'identity' },
    signal: signal ? AbortSignal.any([signal, limit]) : limit,
  };
  let manifestBytes;
  let signature;
  try {
    const url = await findListUrl(fetchImpl, repository, init);
    const follow = followToFileStorage(fetchImpl);
    manifestBytes = await fetchSmallFile(follow, url, init, LARGEST_LIST);
    signature = (await fetchSmallFile(follow, `${url}.sig`, init, LARGEST_SIGNATURE)).toString('utf8').trim();
  } catch (error) {
    signal?.throwIfAborted();
    if (error.code === 'LIST_NOT_PUBLISHED') throw error;
    throw listError('LIST_UNREACHABLE', 'The list of Brightdesk applications could not be fetched', error);
  }
  signal?.throwIfAborted();

  try {
    // Only used to choose between the trusted keys. The signature must still be right for that key.
    const { keyId } = JSON.parse(manifestBytes.toString('utf8'));
    return verifyAppManifest({
      manifestBytes, signature, keyId, trustedKeys, now,
      minimumSequence: lastAccepted?.sequence ?? 0,
      minimumManifestSha256: lastAccepted?.manifestSha256 ?? null,
    });
  } catch (error) {
    throw listError('LIST_REFUSED', 'The list of Brightdesk applications did not pass its checks', error);
  }
}

/**
 * Download one package, or reuse the copy that is already in the folder.
 * The signed size and SHA-256 are checked either way. With `resume`, a download
 * that was cut off goes on where it stopped.
 */
export async function downloadAppPackage(appManifest, id, options = {}) {
  const { destination, fetchImpl = globalThis.fetch, signal, onProgress, resume } = options;
  if (!isVerifiedManifest(appManifest?.verified)) throw new Error('A verified, unexpired application manifest is required');
  const item = readPackages(appManifest.verified).packages.find(entry => entry.id === id);
  if (!item) throw new Error(`This manifest has no package ${id}`);
  if (typeof destination !== 'string' || destination === '') throw new TypeError('A destination directory is required');

  const path = join(destination, item.fileName);
  try {
    const { sha256 } = await hashFile(path, item.size, signal);
    if (sha256 === item.sha256) return Object.freeze({ path, reused: true, sha256 });
    throw new Error(`${item.fileName} is already in the folder, but it is damaged or different. Move it away and try again`);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const saved = await downloadResource(item.resource, {
    destination,
    allowedOrigins: [RELEASE_ORIGIN],
    maxBytes: LARGEST_PACKAGE,
    fetchImpl: followToFileStorage(fetchImpl),
    signal,
    onProgress,
    resume,
  });
  // An AppImage is started directly, and the Debian installer reads its file as another user.
  await chmod(saved.path, item.format === 'appimage' ? 0o755 : 0o644);
  return Object.freeze({ path: saved.path, reused: false, sha256: saved.sha256 });
}

/**
 * Check packages that were saved earlier, without a connection. The signature
 * must be right, but the list may have expired: that date limits what is fetched
 * as new, not the use of files someone already has. `expired` says so.
 */
export async function verifyAppPackageFolder({ directory, now = Date.now(), signal, ...options }) {
  let issuedAt;
  try {
    // Only used as the time to check at. The same bytes must still pass the signature check.
    issuedAt = Date.parse(JSON.parse(Buffer.from(options.manifestBytes).toString('utf8')).issuedAt);
  } catch { /* verifyAppManifest reports what is wrong */ }
  const appManifest = verifyAppManifest({ ...options, now: Number.isSafeInteger(issuedAt) ? issuedAt : now });
  const packages = [];
  for (const { resource, ...item } of appManifest.packages) {
    const path = join(directory, item.fileName);
    let status;
    try {
      status = (await hashFile(path, item.size, signal)).sha256 === item.sha256 ? 'verified' : 'damaged';
    } catch (error) {
      if (signal?.aborted) throw error;
      status = error.code === 'ENOENT' ? 'missing' : 'unreadable';
    }
    packages.push(Object.freeze({ ...item, path, status }));
  }
  return Object.freeze({ expired: Date.parse(appManifest.verified.manifest.expiresAt) <= now, packages: Object.freeze(packages) });
}
