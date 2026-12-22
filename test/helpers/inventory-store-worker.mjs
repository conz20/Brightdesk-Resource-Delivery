import { setTimeout as delay } from 'node:timers/promises';
import { createResourceInventoryStore } from '../../src/resource-inventory-store.mjs';
import { fingerprintResourceInventory } from '../../src/resource-inventory-fingerprint.mjs';

const [mode, directory, count] = process.argv.slice(2);
// The test runner also loads this file directly, without a mode; do nothing then.
const store = mode ? createResourceInventoryStore({ directory }) : null;

if (mode === 'hold') {
  await store.withResourceStoreLock(async () => {
    process.stdout.write('locked\n');
    await delay(60_000);
  });
} else if (mode === 'increment') {
  for (let index = 0; index < Number(count); index += 1) {
    await store.withResourceStoreLock(async () => {
      const current = await store.getCurrentInventory();
      // Widen the race window so a missing lock would lose updates.
      await delay(2);
      await store.persistInventory(
        { ...current, manifestSequence: current.manifestSequence + 1, manifestSha256: 'a'.repeat(64) },
        {
          expectedManifestSequence: current.manifestSequence,
          expectedManifestSha256: current.manifestSha256,
          expectedInventorySha256: fingerprintResourceInventory(current),
        },
      );
    });
  }
}
