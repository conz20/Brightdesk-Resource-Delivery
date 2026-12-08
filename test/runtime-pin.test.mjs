import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));

test('pins the approved Node.js runtime without silently accepting a different major or patch', () => {
  assert.equal(packageJson.engines.node, '26.14.0');
  assert.match(packageJson.scripts['check:node'], /v26\.14\.0/);
  assert.match(packageJson.scripts.verify, /npm run check:node/);
});
