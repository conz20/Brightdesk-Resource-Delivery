import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as sqlite from 'node:sqlite';
import { fingerprintResourceInventory } from './resource-inventory-fingerprint.mjs';

// Electron 45 embeds Node.js 24, which only has the older DatabaseSync name.
// A named import of Database would stop this whole package loading there.
const Database = sqlite.Database ?? sqlite.DatabaseSync;

const INVENTORY_FILE = 'resource-inventory.sqlite';
const LOCK_FILE = 'resource-store-lock.sqlite';
const DEFAULT_LOCK_TIMEOUT_MS = 30_000;
const LOCK_RETRY_MS = 25;
const TRANSACTION_TIMEOUT_MS = 5_000;
const SQLITE_BUSY = 5;

function assertDatabaseIntegrity(database) {
  const rows = database.prepare('PRAGMA quick_check').all();
  if (rows.length !== 1 || rows[0].quick_check !== 'ok') {
    throw new Error('SQLite integrity check failed; refusing to use the Brightdesk resource store');
  }
}

function emptyInventory() {
  return { schemaVersion: 1, manifestSequence: 0, manifestSha256: null, resources: [] };
}

function isBusy(error) {
  // Extended result codes keep the primary code in the low byte.
  return Number.isInteger(error?.errcode) && (error.errcode & 0xff) === SQLITE_BUSY;
}

function assertInventory(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      value.schemaVersion !== 1 || !Array.isArray(value.resources)) {
    throw new TypeError('Resource inventory must use schemaVersion 1 and contain a resources array');
  }
}

async function assertRegularOrAbsent(path) {
  try {
    const info = await lstat(path);
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new Error('Resource inventory storage must use regular files, not links');
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

function readInventory(database) {
  const row = database.prepare('SELECT fingerprint, inventory FROM resource_inventory WHERE id = 1').get();
  if (!row) return emptyInventory();
  const inventory = JSON.parse(row.inventory);
  assertInventory(inventory);
  if (fingerprintResourceInventory(inventory) !== row.fingerprint) {
    throw new Error('Stored resource inventory does not match its fingerprint; refusing to use it');
  }
  return inventory;
}

/**
 * Create the inventory and lock adapters required by the install, update,
 * uninstall and recovery operations.
 *
 * Every product sharing one resource store must pass the same directory. It
 * must already exist on a local disk and be writable only by the application.
 * The lock is an operating-system file lock held by SQLite, so it is released
 * when its process exits or crashes. It is not reentrant.
 */
export function createResourceInventoryStore(options = {}) {
  const { directory, lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS } = options;
  if (typeof directory !== 'string' || directory.length === 0) {
    throw new TypeError('An application-owned inventory directory is required');
  }
  if (!Number.isSafeInteger(lockTimeoutMs) || lockTimeoutMs < 0) {
    throw new RangeError('Lock timeout must be a non-negative safe integer');
  }

  async function storagePath(name) {
    const info = await lstat(directory);
    if (info.isSymbolicLink() || !info.isDirectory()) {
      throw new TypeError('Inventory directory must be an existing real directory, not a link');
    }
    const path = join(await realpath(directory), name);
    await assertRegularOrAbsent(path);
    return path;
  }

  async function withInventoryDatabase(operation) {
    const database = new Database(await storagePath(INVENTORY_FILE), { timeout: TRANSACTION_TIMEOUT_MS });
    try {
      assertDatabaseIntegrity(database);
      // Flush the inventory and its directory entry before a commit returns.
      database.exec('PRAGMA synchronous = EXTRA');
      database.exec('BEGIN IMMEDIATE');
      try {
        database.exec(`CREATE TABLE IF NOT EXISTS resource_inventory (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          fingerprint TEXT NOT NULL,
          inventory TEXT NOT NULL
        ) STRICT`);
        const result = operation(database);
        database.exec('COMMIT');
        return result;
      } catch (error) {
        if (database.isTransaction) database.exec('ROLLBACK');
        throw error;
      }
    } finally {
      database.close();
    }
  }

  async function getCurrentInventory() {
    return withInventoryDatabase(readInventory);
  }

  async function persistInventory(nextInventory, expectedState) {
    assertInventory(nextInventory);
    if (!expectedState || typeof expectedState.expectedInventorySha256 !== 'string') {
      throw new TypeError('The expected prior inventory state is required');
    }
    const serialized = JSON.stringify(nextInventory);
    const fingerprint = fingerprintResourceInventory(nextInventory);
    await withInventoryDatabase(database => {
      const current = readInventory(database);
      if (fingerprintResourceInventory(current) !== expectedState.expectedInventorySha256 ||
          (current.manifestSequence ?? 0) !== expectedState.expectedManifestSequence ||
          (current.manifestSha256 ?? null) !== expectedState.expectedManifestSha256) {
        throw new Error('Resource inventory changed since it was read; refusing to overwrite it');
      }
      database.prepare(`INSERT INTO resource_inventory (id, fingerprint, inventory) VALUES (1, ?, ?)
        ON CONFLICT (id) DO UPDATE SET fingerprint = excluded.fingerprint, inventory = excluded.inventory`)
        .run(fingerprint, serialized);
    });
  }

  async function withResourceStoreLock(operation) {
    if (typeof operation !== 'function') throw new TypeError('A locked operation is required');
    // No SQLite busy timeout here: it would block this process's event loop,
    // including an operation in this same process that must finish first.
    const database = new Database(await storagePath(LOCK_FILE), { timeout: 0 });
    try {
      const deadline = performance.now() + lockTimeoutMs;
      for (;;) {
        try {
          database.exec('BEGIN EXCLUSIVE');
          break;
        } catch (error) {
          if (!isBusy(error)) throw error;
          if (performance.now() >= deadline) {
            throw new Error('Another Brightdesk application is using the resource store; try again later', { cause: error });
          }
          await delay(LOCK_RETRY_MS);
        }
      }
      assertDatabaseIntegrity(database);
      return await operation();
    } finally {
      // Closing ends the write-free transaction and releases the file lock.
      database.close();
    }
  }

  return Object.freeze({ getCurrentInventory, persistInventory, withResourceStoreLock });
}
