import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PACKAGE_FORMATS, appPackageFileName } from '../src/app-packages.mjs';

// Uses the tool the way a person does: in a real terminal, typing the password.
// Every key here is a practice key, made for one test and deleted with its folder.
const TOOL = fileURLToPath(new URL('../tools/release-key.mjs', import.meta.url));
const practice = 'practice words only';
const NAME = 'practice-main';

// Node.js cannot open a terminal by itself, and Python can.
const TERMINAL = `
import json, os, pty, select, subprocess, sys, time
command, steps = json.loads(sys.argv[1])
screen, terminal = pty.openpty()
tool = subprocess.Popen(command, stdin=terminal, stdout=terminal, stderr=terminal, start_new_session=True)
shown, seen, end = b"", 0, time.time() + 60
while True:
    ready = select.select([screen], [], [], 0.2)[0]
    if ready:
        shown += os.read(screen, 4096)
    if steps:
        at = shown.find(steps[0][0].encode(), seen)
        if at >= 0:
            seen = at + len(steps[0][0].encode())
            os.write(screen, steps.pop(0)[1].encode())
    if not ready and tool.poll() is not None:
        break
    if time.time() > end:
        tool.kill()
        break
print(json.dumps({"status": tool.wait(), "shown": shown.decode("utf-8", "replace"), "left": len(steps)}))
`;

function type(args, steps = []) {
  const command = [process.execPath, TOOL, ...args];
  const run = spawnSync('python3', ['-I', '-c', TERMINAL, JSON.stringify([command, steps])], { encoding: 'utf8', timeout: 90_000 });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout);
  assert.equal(result.left, 0, `the tool did not ask for everything:\n${result.shown}`);
  assert.ok(!result.shown.includes(practice), 'the password was shown');
  return result;
}

const hasTerminal = process.platform !== 'win32'
  && (Boolean(process.env.CI) || spawnSync('python3', ['--version']).status === 0);
const options = { skip: hasTerminal ? false : 'needs python3 on macOS or Linux' };

async function folder(t) {
  const path = await mkdtemp(join(tmpdir(), 'brightdesk-release-key-terminal-'));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}

test('in a real terminal, a typed password makes a key and seals a list, and never shows', options, async t => {
  const stick = await folder(t);
  const release = await folder(t);
  for (const format of PACKAGE_FORMATS) {
    await writeFile(join(release, appPackageFileName('pages', format, '0.1.0')), `made-up ${format}`);
  }
  const key = join(stick, NAME);
  const made = type(['make-key', stick, '--name', NAME], [['type): ', `${practice}\r`], ['again: ', `${practice}\r`]]);
  assert.equal(made.status, 0, made.shown);
  assert.match(made.shown, /SECRET/);
  assert.ok(!(await readFile(`${key}.private.json`, 'utf8')).includes(practice));

  assert.equal(type(['make-list', release, '--version', '0.1.0', '--apps', 'pages']).status, 0);
  const seal = ['seal', release, '--key', `${key}.private.json`, '--number', '1'];
  const wrong = type(seal, [[`${NAME}: `, 'not the password\r']]);
  assert.equal(wrong.status, 1);
  assert.match(wrong.shown, /password is wrong/);
  assert.equal(type(seal, [[`${NAME}: `, `${practice}\r`]]).status, 0);
  const checked = type(['check', release, '--public', `${key}.public.json`]);
  assert.equal(checked.status, 0, checked.shown);
  assert.match(checked.shown, /6 of 6 files are right/);
});

test('in a real terminal, Ctrl+C stops without making a key', options, async t => {
  const stick = await folder(t);
  const stopped = type(['make-key', stick, '--name', NAME], [['type): ', '\x03']]);
  assert.equal(stopped.status, 1);
  assert.match(stopped.shown, /Stopped/);
  assert.deepEqual(await readdir(stick), []);
});
