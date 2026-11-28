import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { verifyRecord, maxRecordBytes } from '../src/verify-record.ts';

const fixture = resolve('evidence/v0.6-demo.quorum.json');
const source = readFileSync(fixture, 'utf8');
const cli = resolve('src/cli.ts');
const contract = { format: 'quorum-verification', version: 1 };
const statuses = ['verified', 'rejected', 'usage', 'unreadable'];

function runCli(cwd: string, args: string[], code: number) {
  const result = spawnSync(
    process.execPath,
    [cli, 'record', 'verify', ...args],
    { cwd, env: {}, encoding: 'utf8', timeout: 8000 },
  );
  assert.ifError(result.error);
  assert.equal(result.status, code, result.stderr);
  assert.equal(result.stderr, '');
  assert.equal(result.stdout.trimEnd().split('\n').length, 1);
  const record = JSON.parse(result.stdout);
  assert.deepEqual(record, verifyRecord(args, cwd));
  if (code)
    assert.deepEqual(record, {
      ...contract,
      status: statuses[code],
      exitCode: code,
    });
  return record;
}
function temp(t: import('node:test').TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'quorum verifier '));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
type Entry = {
  id: string;
  kind: string;
  status: string;
  links: { relation: string; id: string }[];
  votes?: {
    adopt: number;
    revise: number;
    abstain: number;
    unrecorded: number;
  };
};
function encoded(entries: Entry[]) {
  const body = { format: 'quorum-decision', version: 1, entries };
  const sha256 = createHash('sha256')
    .update(JSON.stringify(body))
    .digest('hex');
  return JSON.stringify({ ...body, sha256 }, null, 2) + '\n';
}

test('verifier CLI returns stable counts, including revise, undecided and no verdict', (t) => {
  const dir = temp(t),
    out = join(dir, '-decision file.json');
  writeFileSync(out, source);
  const verified = runCli(dir, ['--', basename(out)], 0);
  assert.deepEqual(verified, {
    ...contract,
    status: 'verified',
    exitCode: 0,
    recordVersion: 1,
    recordSha256:
      '292c39f86b866e9b494afc6745d38b3bc1a7ab747d5c70944f278a37b3c9d2ee',
    entries: 12,
    verdicts: { adopt: 1, revise: 0, undecided: 0 },
  });
  for (const outcome of ['revise', 'undecided', 'absent']) {
    const entries: Entry[] = JSON.parse(source).entries;
    if (outcome === 'absent') entries.pop();
    else {
      entries.at(-1)!.status = outcome;
      entries.at(-2)!.votes = {
        adopt: 0,
        revise: outcome === 'revise' ? 2 : 0,
        abstain: outcome === 'revise' ? 1 : 3,
        unrecorded: 0,
      };
    }
    writeFileSync(out, encoded(entries));
    const summary = runCli(dir, [out], 0);
    assert.equal(summary.status, 'verified');
    assert.deepEqual(summary.verdicts, {
      adopt: 0,
      revise: Number(outcome === 'revise'),
      undecided: Number(outcome === 'undecided'),
    });
  }
});
test('invalid invocation and missing local file return distinct compact JSON', (t) => {
  const dir = temp(t);
  for (const args of [
    [],
    ['a', 'b'],
    ['-'],
    ['--'],
    ['--live'],
    ['file:///example'],
    ['https://example.invalid/fixture'],
  ])
    runCli(dir, args, 2);
  runCli(dir, ['synthetic-missing-private-marker'], 3);
  assert.deepEqual(readdirSync(dir), []);
});
test('untrusted files are bounded and verification leaves bytes, mode, timestamp and directory intact', (t) => {
  const dir = temp(t),
    p = join(dir, 'canary-local-path'),
    check = (code: number) => runCli(dir, [p], code);
  for (const data of [
    Buffer.from([255]),
    Buffer.alloc(maxRecordBytes + 1),
    Buffer.from('{'),
    Buffer.from(source.replace('292c39', '192c39')),
    Buffer.from(source.replace('"opened"', '"https://example.invalid/canary"')),
    Buffer.from(source.replace('"version": 1', '"version": 2')),
    Buffer.from(
      source.replace('"format":', '"private": "do not emit", "format":'),
    ),
  ]) {
    writeFileSync(p, data);
    const before = lstatSync(p, { bigint: true });
    check(1);
    const after = lstatSync(p, { bigint: true });
    assert.equal(before.mtimeNs, after.mtimeNs);
    assert.equal(before.mode, after.mode);
    assert.deepEqual(data, readFileSync(p));
    assert.deepEqual(readdirSync(dir), [basename(p)]);
  }
  rmSync(p);
  symlinkSync(fixture, p);
  check(1);
  rmSync(p);
  mkdirSync(p);
  check(1);
  rmSync(p, { recursive: true });
  writeFileSync(p, source);
  linkSync(p, p + '.link');
  check(1);
  rmSync(p);
  rmSync(p + '.link');
  if (process.platform !== 'win32') {
    const mkfifo = spawnSync('mkfifo', [p]);
    assert.equal(mkfifo.status, 0);
    check(1);
  }
});
test('recomputed checksums cannot legitimize broken references, omitted context or excessive entries', (t) => {
  const dir = temp(t),
    p = join(dir, 'input');
  const variants: ((a: Entry[]) => void)[] = [
    (a) => {
      a[5].links[1].id = 'n999';
    },
    (a) => {
      a[5].links[1].id = 'n3';
    },
    (a) => {
      a[7].links = a[7].links.filter((x) => x.relation !== 'replaces');
    },
    (a) => {
      a[11].links = a[11].links.filter((x) => x.relation !== 'decision-check');
    },
    (a) => {
      a.push({
        id: 'n13',
        kind: 'proposal',
        status: 'recorded',
        links: [
          { relation: 'topic', id: 'n1' },
          { relation: 'replaces', id: 'n8' },
          { relation: 'same-turn', id: 'n7' },
        ],
      });
    },
    (a) => {
      a.push({
        id: 'n13',
        kind: 'objection',
        status: 'floor-granted',
        links: [
          { relation: 'topic', id: 'n1' },
          { relation: 'request', id: 'n6' },
        ],
      });
    },
    (a) => {
      a[10].votes!.adopt = 0;
      a[10].votes!.abstain = 3;
    },
    (a) => {
      a[1].links.push({ relation: 'topic', id: 'n1' });
    },
    (a) => {
      a.length = 0;
      for (let i = 1; i <= 4097; i++)
        a.push({ id: 'n' + i, kind: 'topic', status: 'opened', links: [] });
    },
  ];
  for (const change of variants) {
    const entries: Entry[] = JSON.parse(source).entries;
    change(entries);
    writeFileSync(p, encoded(entries));
    runCli(dir, [p], 1);
  }
});
