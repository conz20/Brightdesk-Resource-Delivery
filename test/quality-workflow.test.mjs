import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const workflow = await readFile(new URL('../.github/workflows/quality.yml', import.meta.url), 'utf8');

test('runs quality checks for opened, updated, reopened and ready non-draft pull requests', () => {
  assert.match(workflow, /pull_request:\s*\n\s*types:\s*\[opened, synchronize, reopened, ready_for_review\]/);
  assert.match(workflow, /if:\s*github\.event_name != 'pull_request' \|\| github\.event\.pull_request\.draft == false/);
});

test('uses the approved exact Node.js LTS version on GitHub-hosted runners', () => {
  assert.match(workflow, /runs-on:\s*ubuntu-24\.04/);
  assert.match(workflow, /node-version:\s*26\.14\.0/);
  assert.match(workflow, /run:\s*npm run verify/);
});
