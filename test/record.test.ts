import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { readLog } from '../src/journal.ts';
import {
  deriveRecord,
  parseRecord,
  renderRecord,
} from '../src/decision-record.ts';

const cli = resolve('src/cli.ts');
function invoke(...args: string[]) {
  return spawnSync(process.execPath, [cli, ...args], {
    encoding: 'utf8',
    env: { PATH: '/usr/bin:/bin' },
    timeout: 12000,
  });
}
function ok(...args: string[]) {
  const r = invoke(...args);
  assert.equal(r.status, 0, r.stderr);
  return r;
}
function bad(...args: string[]) {
  const r = invoke(...args);
  assert.notEqual(r.status, 0);
  return r;
}
function work(t: { after: (f: () => void) => void }) {
  const d = mkdtempSync(join(tmpdir(), 'quorum-record-'));
  t.after(() => rmSync(d, { force: true, recursive: true }));
  return d;
}
function session(out: string) {
  return /^Session  (.+)$/m.exec(out)![1];
}
const filenames = (dir: string) =>
  readdirSync(dir)
    .filter((n) => /^\d{6}\.json$/.test(n))
    .sort();
const snapshot = (dir: string) =>
  filenames(dir).map((n) => readFileSync(join(dir, n), 'utf8'));
const token = 'UnusualCanary4087',
  marker = token + '\u2066 <b>synthetic</b> https://example.invalid/fixture';
function rewrite(dir: string, f: (e: any) => void) {
  for (const n of filenames(dir)) {
    const path = join(dir, n);
    const e = JSON.parse(readFileSync(path, 'utf8'));
    f(e);
    writeFileSync(path, JSON.stringify(e) + '\n');
  }
}
function refs(
  nodes: ReturnType<typeof deriveRecord>['entries'],
  kind: string,
  status: string,
) {
  const node = nodes.find((n) => n.kind === kind && n.status === status);
  assert.ok(node, kind + ' ' + status);
  return node;
}
test('preview lists fields, exports only approved exact bytes and preserves the objection → replacement → check → verdict chain', (t) => {
  const dir = work(t),
    s = session(ok('demo', '--root', dir, '--allow-fixture').stdout),
    before = snapshot(s),
    names = readdirSync(dir),
    dest = join(dir, 'decision.quorum.json');
  const preview = ok('record', 'preview', s);
  assert.deepEqual(readdirSync(dir), names);
  assert.deepEqual(snapshot(s), before);
  assert.match(preview.stderr, /Account|account/);
  const { sha256, entries } = parseRecord(preview.stdout);
  const requested = refs(entries, 'objection', 'requested'),
    granted = refs(entries, 'objection', 'floor-granted'),
    check = refs(entries, 'check', 'passed'),
    verdict = refs(entries, 'verdict', 'adopt');
  const ref = (id: string, rel: string) =>
    entries.find((n) => n.id === id)!.links.find((l) => l.relation === rel)?.id;
  assert.equal(ref(granted.id, 'request'), requested.id);
  assert.equal(ref(verdict.id, 'decision-check'), check.id);
  const proposal = ref(verdict.id, 'proposal')!;
  assert.equal(ref(check.id, 'proposal'), proposal);
  assert.equal(ref(proposal, 'same-turn'), granted.id);
  assert.equal(ref(proposal, 'replaces'), ref(requested.id, 'proposal'));
  bad('record', 'export', s, '--out', dest);
  bad('record', 'export', s, '--approve', '0'.repeat(64), '--out', dest);
  assert.deepEqual(readdirSync(dir), names);
  ok('record', 'export', s, '--approve', sha256, '--out', dest);
  assert.equal(statSync(dest).mode & 0o777, 0o600);
  assert.equal(readFileSync(dest, 'utf8'), preview.stdout);
  assert.deepEqual(snapshot(s), before);
  bad('record', 'export', s, '--approve', sha256, '--out', dest);
  assert.equal(readFileSync(dest, 'utf8'), preview.stdout);
  bad(
    'record',
    'export',
    s,
    '--approve',
    sha256,
    '--out',
    join(s, 'local.quorum.json'),
  );
  const future = join(dir, 'future.quorum.json');
  writeFileSync(
    join(s, String(before.length + 1).padStart(6, '0') + '.json'),
    JSON.stringify({
      v: 2,
      seq: before.length + 1,
      roundId: 0,
      type: 'topic',
      text: 'Another local question.',
    }) + '\n',
  );
  assert.match(
    bad('record', 'export', s, '--approve', sha256, '--out', future).stderr,
    /checksum differs/,
  );
  rmSync(s, { recursive: true });
  assert.equal(ok('record', 'replay', dest).stdout, ok('replay', dest).stdout);
});
test('existing and concurrent destinations remain intact; sources refuse linked event files', async (t) => {
  const dir = work(t),
    s = session(ok('demo', '--root', dir).stdout);
  const { sha256 } = parseRecord(ok('record', 'preview', s).stdout);
  const target = join(dir, 'claim.quorum.json'),
    args = ['record', 'export', s, '--approve', sha256, '--out', target];
  const parallel = () =>
    new Promise<number | null>((done, reject) => {
      const p = spawn(process.execPath, [cli, ...args], {
        env: {},
        stdio: 'ignore',
      });
      p.on('exit', done);
      p.on('error', reject);
    });
  assert.deepEqual(
    (await Promise.all([parallel(), parallel()])).sort(),
    [0, 1],
  );
  const contents = readFileSync(target);
  const alias = join(dir, 'alias.quorum.json');
  symlinkSync(target, alias);
  bad('record', 'export', s, '--approve', sha256, '--out', alias);
  assert.deepEqual(readFileSync(target), contents);
  const event = join(s, filenames(s)[0]),
    other = join(dir, 'placeholder');
  renameSync(event, other);
  symlinkSync(other, event);
  assert.match(bad('record', 'preview', s).stderr, /Cannot preview/);
});
test('unknown/private fields, identifiers, usage and benign markup cannot affect safe bytes or leak through error output', (t) => {
  const dir = work(t),
    s = session(ok('provider-check', '--root', dir, '--jev').stdout),
    original = ok('record', 'preview', s).stdout;
  rewrite(s, (e) => {
    e[marker] = { other: marker };
    if (e.type === 'session') {
      e.config.prefixes.Ada = marker;
      e.config.models = [
        'private/a-' + token,
        'private/b-' + token,
        'private/c-' + token,
      ];
      e.config.id = '01234567-0000-0000-0000-0123456789ab';
      e.config.spend.metadata = marker;
    }
    if (e.type === 'ballots')
      for (const b of e.ballots) {
        b.reason = marker;
        b.extra = marker;
      }
    if (e.type === 'reserved') e.billing = { account: marker };
    if (e.type === 'spend-reserved') e.lane = e.model = marker;
    if (e.type === 'topic' || e.type === 'delta') e.text = marker;
    if (e.type === 'usage') e.usage.extension = marker;
    if (e.type === 'yield') e.question = { to: 'Ada', text: marker };
  });
  const p = ok('record', 'preview', s);
  assert.equal(p.stdout, original);
  assert.ok(!p.stderr.includes(token));
  const badPath = join(s, filenames(s)[0]);
  writeFileSync(badPath, '{"private":"' + marker + '" broken');
  const error = bad('record', 'preview', s);
  assert.ok(!(error.stderr + error.stdout).includes(token));
});
test('scoped review exports linked observations without repository, excerpt, symbol, path or source fingerprint', (t) => {
  const dir = work(t);
  const made = spawnSync('python3', ['test/review_fixture.py', '--path'], {
    env: { TMPDIR: dir, PATH: '/usr/bin:/bin' },
    encoding: 'utf8',
  });
  assert.equal(made.status, 0, made.stderr);
  const fixture = made.stdout.trim(),
    repo = join(fixture, 'checkout'),
    s = session(
      ok(
        'review',
        '--repo',
        repo,
        '--diff',
        join(fixture, 'change.diff'),
        '--file',
        'src/retry.ts',
        '--check',
        'fallback-zero',
        '--root',
        dir,
      ).stdout,
    );
  const p = ok('record', 'preview', s);
  const { entries, sha256 } = parseRecord(p.stdout);
  const finding = refs(entries, 'evidence', 'fallback-finding'),
    check = refs(entries, 'check', 'comparison-recorded'),
    verdict = refs(entries, 'verdict', 'revise'),
    obj = refs(entries, 'objection', 'requested');
  assert.ok(
    check.links.some((l) => l.relation === 'finding' && l.id === finding.id),
  );
  assert.ok(obj.links.some((l) => l.id === finding.id));
  assert.ok(
    verdict.links.some(
      (l) => l.relation === 'topic-comparison' && l.id === check.id,
    ),
  );
  bad(
    'record',
    'export',
    s,
    '--approve',
    sha256,
    '--out',
    join(repo, 'private.quorum.json'),
  );
  rewrite(s, (e) => {
    if (e.type === 'session') {
      const r = e.config.review;
      r.repo = marker;
      r.repoRoot = join(dir, token);
      r.files[0].path = r.findings[0].path = token + '.ts';
      r.files[0].sample = [marker];
      r.findings[0].name = token;
      r.findings[0].observation.trace = { nested: marker };
    }
    if (e.type === 'idle' && e.verdict)
      e.verdict.reason = e.verdict.reason
        .replaceAll('src/retry.ts', token + '.ts')
        .replace('(retries,', '(' + token + ',');
  });
  const redacted = ok('record', 'preview', s);
  assert.equal(redacted.stdout, p.stdout);
  const dest = join(dir, 'review.quorum.json');
  ok('record', 'export', s, '--approve', sha256, '--out', dest);
  for (const text of [
    p.stdout,
    redacted.stderr,
    readFileSync(dest, 'utf8'),
    ok('record', 'replay', dest).stdout,
  ])
    for (const secret of [
      token,
      'src/retry.ts',
      dir,
      'value ??',
      '<b>',
      'https://',
    ])
      assert.ok(!text.includes(secret));
});
test('canonical replay refuses unexpected fields, unchecked bytes and broken or cross-topic links even after a fresh checksum', (t) => {
  const dir = work(t),
    s = session(ok('demo', '--allow-fixture', '--root', dir).stdout),
    base = JSON.parse(ok('record', 'preview', s).stdout);
  const rehash = (r: any) => {
    const { sha256, ...rest } = r;
    return (
      JSON.stringify(
        {
          ...rest,
          sha256: createHash('sha256')
            .update(JSON.stringify(rest))
            .digest('hex'),
        },
        null,
        2,
      ) + '\n'
    );
  };
  for (const mutate of [
    (r: any) => (r.version = 2),
    (r: any) => (r.entries[0].uri = marker),
    (r: any) => (r.entries.at(-1).status = marker),
    (r: any) => (r.entries.at(-1).links[1].id = 'n999'),
    (r: any) =>
      (r.entries.at(-1).links = r.entries
        .at(-1)
        .links.filter((l: any) => l.relation !== 'decision-check')),
    (r: any) =>
      (r.entries.find((n: any) => n.kind === 'ballot').votes.adopt = 19),
    (r: any) =>
      (r.entries[0] = { kind: 'topic', id: 'n1', status: 'opened', links: [] }),
    (r: any) => {
      const id = 'n' + (r.entries.length + 1);
      r.entries.push(
        { id, kind: 'topic', status: 'opened', links: [] },
        {
          id: 'n' + (r.entries.length + 2),
          kind: 'proposal',
          status: 'recorded',
          links: [{ relation: 'topic', id: 'n1' }],
        },
      );
    },
  ]) {
    const r = structuredClone(base);
    mutate(r);
    assert.throws(() => parseRecord(rehash(r)), /Invalid decision record/);
  }
  assert.throws(() => parseRecord(JSON.stringify(base)), /checksum/);
  const corrupt = { ...base, sha256: '0'.repeat(64) };
  assert.throws(
    () => parseRecord(JSON.stringify(corrupt, null, 2) + '\n'),
    /checksum/,
  );
  const blank = deriveRecord(readLog(s).slice(0, 1));
  assert.match(renderRecord(blank.entries), /No topic or verdict/);
});
