// Release test against the pinned Pi loader. No agent session is created.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [hostDir, extensionPath, recordPath] = process.argv
  .slice(2)
  .map((p) => resolve(p));
const host = JSON.parse(readFileSync(join(hostDir, 'package.json'), 'utf8'));
assert.equal(host.name, '@earendil-works/pi-coding-agent');
assert.equal(host.version, '1.7.0');
const { loadExtensions } = await import(
  pathToFileURL(join(hostDir, 'dist/core/extensions/loader.js')).href
);
const loaded = await loadExtensions([extensionPath], dirname(recordPath));
assert.deepEqual(loaded.errors, []);
assert.equal(loaded.extensions.length, 1);
const ext = loaded.extensions[0];
assert.deepEqual([...ext.commands.keys()], ['quorum-verify']);
for (const field of [
  'tools',
  'handlers',
  'shortcuts',
  'flags',
  'messageRenderers',
  'entryRenderers',
])
  assert.equal(ext[field].size, 0);
const cmd = ext.commands.get('quorum-verify');
for (const [argument, status, exitCode] of [
  [basename(recordPath), 'verified', 0],
  ['', 'usage', 2],
  ['missing-file.quorum.json', 'unreadable', 3],
  ['https://example.invalid/record', 'usage', 2],
]) {
  const notices = [];
  await cmd.handler(argument, {
    cwd: dirname(recordPath),
    ui: {
      notify: (message, level) => notices.push([JSON.parse(message), level]),
    },
  });
  assert.equal(notices.length, 1);
  const [[result, level]] = notices;
  assert.equal(result.status, status);
  assert.equal(result.exitCode, exitCode);
  assert.equal(level, exitCode ? 'error' : 'info');
  if (!exitCode) {
    assert.deepEqual(result.verdicts, { adopt: 1, revise: 0, undecided: 0 });
    assert.equal(result.entries, 12);
    assert.equal(
      result.recordSha256,
      '292c39f86b866e9b494afc6745d38b3bc1a7ab747d5c70944f278a37b3c9d2ee',
    );
  }
}
const notices = [];
await cmd.handler(extensionPath, {
  cwd: dirname(recordPath),
  ui: { notify: (m) => notices.push(JSON.parse(m)) },
});
assert.equal(notices[0].status, 'rejected');
assert.equal(notices[0].exitCode, 1);
console.log(
  'PASS  Pi ' +
    host.version +
    ' extension loader, one operator command, zero tools/hooks/shortcuts; all four verification statuses.',
);
