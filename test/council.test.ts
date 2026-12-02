import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { ballot, defaults, jev, local, modelList } from '../src/council.ts';
import { Journal, project, readLog } from '../src/journal.ts';
import { clean } from '../src/terminal.ts';
const cli = resolve('src/cli.ts'),
  wire = resolve('test/mock-cli.ts');
function run(args: string[], env: Record<string, string> = {}, mock = false) {
  return spawnSync(process.execPath, [mock ? wire : cli, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8', NO_COLOR: '1', ...env },
    timeout: 15000,
  });
}
function temp(t: { after: (f: () => void) => void }) {
  const root = mkdtempSync(join(tmpdir(), 'quorum-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}
const session = (root: string) =>
  join(root, readdirSync(root).find((f) => f.startsWith('council-'))!);

test('credential-free demo streams a single floor, grants the fixture and replays to the same transcript', (t) => {
  const root = temp(t),
    proc = run(['demo', '--root', root, '--allow-fixture']);
  assert.equal(proc.status, 0, proc.stderr);
  const dir = session(root),
    es = readLog(dir);
  assert.deepEqual(
    es.filter((e) => e.type === 'floor').map((e) => e.seat),
    ['Ada', 'Lin', 'Ren'],
  );
  assert.ok(es.filter((e) => e.type === 'delta').length > 30);
  assert.match(proc.stdout, /returned 9/);
  assert.equal(project(es).floor, null);
  assert.equal(project(es).calls, 15);
  assert.match(proc.stdout, /All peers abstained/);
  assert.match(proc.stdout, /reported cache reads unavailable/);
  const replay = run(['replay', dir]);
  assert.equal(replay.status, 0, replay.stderr);
  assert.equal(
    replay.stdout.slice(replay.stdout.indexOf('You  ')),
    proc.stdout.slice(proc.stdout.indexOf('You  ')),
  );
  assert.deepEqual(es, readLog(dir));
});
test('journal projection requires known handoff and question recipients', (t) => {
  const root = temp(t);
  const proc = run(['demo', '--root', root]);
  assert.equal(proc.status, 0, proc.stderr);
  const events = readLog(session(root));
  const handoff = events.find((event) => event.type === 'yield' && event.to);
  assert.ok(handoff);
  assert.doesNotThrow(() => project(events));

  function withRecipient(changes: Record<string, unknown>) {
    return JSON.parse(
      JSON.stringify(
        events.map((event) => (event === handoff ? { ...event, ...changes } : event)),
      ),
    );
  }

  assert.throws(
    () => project(withRecipient({ to: 'Guest' })),
    /Invalid yield recipient/,
  );
  assert.throws(
    () => project(withRecipient({
      question: { to: 'Guest', text: 'Can you review this?' },
    })),
    /Invalid yield recipient/,
  );
});

test('fixture permission and lifetime turn/call reservations persist across resume', (t) => {
  const root = temp(t);
  assert.equal(run(['demo', '--root', root, '--turns', '1']).status, 0);
  const dir = session(root);
  assert.equal(project(readLog(dir)).turns.Ada, 1);
  assert.ok(readLog(dir).some((e) => e.type === 'fixture' && !e.allowed));
  assert.match(run(['resume', dir]).stdout, /Turn budget reached/);
  assert.equal(project(readLog(dir)).calls, 4);
  const limited = temp(t);
  assert.match(
    run(['demo', '--root', limited, '--calls', '3']).stdout,
    /Call budget/,
  );
  assert.equal(project(readLog(session(limited))).calls, 0);
});
test('simultaneous writer rejected; finalized records survive a stray partial temp file', (t) => {
  const root = temp(t);
  run(['demo', '--root', root]);
  const dir = session(root);
  const j = new Journal(dir);
  try {
    const count = j.events.length;
    writeFileSync(join(dir, '.event-interrupted'), '{');
    assert.equal(run(['resume', dir]).status, 1);
    assert.equal(readLog(dir).length, count);
  } finally {
    j.close();
  }
  assert.equal(run(['resume', dir]).status, 0);
});
test('priority, invitation, fairness and abstention are independent of ballot order', async () => {
  const req = ballot('Ada', { intent: 'request', reason: 'design' }),
    address = ballot('Lin', { intent: 'address', to: 'Ada', reason: 'detail' });
  const turns = { Ada: 0, Lin: 1, Ren: 0 };
  const decide = (b: (typeof req)[], invited: 'Ada' | null = null) =>
    local.choose({ ballots: b, invited, turns });
  assert.equal((await decide([address, req], 'Ada')).seat, 'Ada');
  assert.equal((await decide([req, address])).seat, 'Lin');
  assert.equal(
    (await decide([req, { ...address, intent: 'objection' }], 'Ada')).seat,
    'Lin',
  );
  assert.equal(
    (await decide([{ ...address, intent: 'request' }, req])).seat,
    'Ada',
  );
  assert.equal((await decide([{ ...req, intent: 'abstain' }])).seat, null);
  assert.throws(() =>
    ballot('Ada', { intent: 'address', to: 'Ada', reason: 'self' }),
  );
  assert.throws(() => modelList([defaults[0], defaults[0], defaults[2]]));
});
test('CLI fails closed on ambiguous live use, invalid models, and invalid budgets', (t) => {
  const root = temp(t);
  for (const args of [
    ['ask', 'topic'],
    ['ask', '--live', 'topic'],
    ['demo', '--turns', '500'],
    ['demo', '--calls', '0'],
    ['demo', '--live'],
    ['demo', '--models', 'x/y,x/y,x/z'],
  ]) {
    const r = run([...args, '--root', root]);
    assert.equal(r.status, 1);
    assert.deepEqual(readdirSync(root), []);
  }
  assert.equal(clean('one\x1b[2J\r\x07two'), 'onetwo');
  assert.match(run(['models', 'gpt-4.1-mini']).stdout, /openai\/gpt-4\.1-mini/);
});
test('real Pi codecs use selected models, repeat stable prefixes, and preserve reported reads through resume', (t) => {
  const root = temp(t),
    capture = join(root, 'requests'),
    env = { QUORUM_CAPTURE: capture };
  const start = run(
    ['provider-check', 'Review the fixture.', '--root', root],
    env,
    true,
  );
  assert.equal(start.status, 0, start.stderr + start.stdout);
  const dir = session(root),
    es = readLog(dir);
  assert.equal(project(es).calls, 7);
  for (const e of es)
    if (e.type === 'usage') {
      assert.equal(e.usage.reportedRead, 7);
      assert.equal(e.usage.reportedWrite, 3);
    }
  assert.equal(run(['resume', dir, '--live']).status, 1);
  const next = run(
    ['resume', dir, '--topic', 'Review a follow-up.'],
    env,
    true,
  );
  assert.equal(next.status, 0, next.stderr);
  assert.deepEqual(readLog(dir).slice(0, es.length), es);
  const requests = readFileSync(capture, 'utf8')
    .trim()
    .split('\n')
    .map((s) => JSON.parse(s));
  assert.deepEqual(
    new Set(requests.map((r) => r.body.model)),
    new Set(defaults),
  );
  for (const seat of ['Ada', 'Lin', 'Ren']) {
    const group = requests.filter((r) => r.lane.endsWith(seat + '-ballot'));
    assert.equal(group.length, 3);
    const [a, b, c] = group;
    assert.equal(a.lane, c.lane);
    for (const r of group) {
      assert.deepEqual(r.body.provider, a.body.provider);
      assert.equal(r.body.provider.allow_fallbacks, false);
      assert.equal(r.body.provider.require_parameters, true);
      assert.equal(r.body.provider.only.length, 1);
      assert.equal(r.body.provider.max_price.request, 0);
    }
    assert.deepEqual(
      a.body.system ?? a.body.messages[0],
      c.body.system ?? c.body.messages[0],
    );
    const lines = (body: {
      messages: { content: string | { text: string }[] }[];
    }) =>
      body.messages
        .flatMap((m) =>
          typeof m.content === 'string'
            ? [m.content]
            : m.content.map((block) => block.text),
        )
        .join('\n');
    // Compare the actual wire content ahead of the final mutable ballot cue.
    const beforeCue = (body: Parameters<typeof lines>[0]) =>
      lines(body).split('BALLOT: Decide')[0];
    assert.ok(beforeCue(b.body).startsWith(beforeCue(a.body)));
    assert.ok(beforeCue(c.body).startsWith(beforeCue(b.body)));
    const own = project(es).peerHistory[seat as 'Ada' | 'Lin' | 'Ren'].filter(
      (line) => line.text.startsWith('YOUR BALLOT: '),
    );
    assert.ok(own.length > 0);
    assert.ok(
      own.every((line) => JSON.parse(line.text.slice(13)).seat === seat),
    );
    for (const request of group)
      assert.ok(
        (request.body.max_tokens ?? request.body.max_completion_tokens) <= 96,
      );
    assert.match(JSON.stringify(b.body.messages), /fixture reply/);
    assert.match(JSON.stringify(c.body.messages), /Review a follow-up/);
  }
});
test('stable prefixes yield an estimate while a stream without cache observations leaves reported reads unknown', (t) => {
  const root = temp(t);
  const runMock = run(
    ['provider-check', '--root', root],
    { QUORUM_CACHE_ABSENT: '1' },
    true,
  );
  assert.equal(runMock.status, 0, runMock.stderr);
  const dir = session(root),
    events = readLog(dir),
    usage = events.filter((e) => e.type === 'usage');
  assert.ok(usage.some((e) => e.usage.estimatedReusableTokens > 0));
  assert.ok(usage.every((e) => e.usage.reportedRead === null));
  const receipt = JSON.parse(run(['spend', dir]).stdout);
  assert.equal(receipt.cache.observedReadTokens, null);
  assert.equal(receipt.cache.repliesWithObservedReads, 0);
  assert.ok(receipt.cache.estimatedReusableTokens > 0);
  const before = events.length;
  assert.equal(run(['resume', dir, '--run-microusd', '100000']).status, 1);
  assert.equal(readLog(dir).length, before);
});
test('Jev is optional, counted, and restricted to eligible choices; failed ballots never receive the floor', async (t) => {
  const root = temp(t);
  const r = run(['provider-check', '--jev', 'topic', '--root', root], {}, true);
  assert.equal(r.status, 0, r.stderr);
  const es = readLog(session(root));
  assert.equal(project(es).calls, 8);
  assert.deepEqual(
    es.filter((e) => e.type === 'floor').map((e) => e.seat),
    ['Lin'],
  );
  const paused = temp(t);
  const nobody = run(
    ['provider-check', '--jev', 'topic', '--root', paused],
    { QUORUM_CHOICE: 'nobody' },
    true,
  );
  assert.equal(nobody.status, 0, nobody.stderr);
  assert.equal(project(readLog(session(paused))).totalTurns, 0);
  const arb = jev('fixture', async () =>
    Response.json({ answers: { floor: { type: 'choice', choice: 'Ren' } } }),
  );
  await assert.rejects(
    arb.choose({
      ballots: [ballot('Ada', { intent: 'request', reason: 'test' })],
      turns: { Ada: 0, Lin: 0, Ren: 0 },
      invited: null,
    }),
  );
  const bad = temp(t);
  const fail = run(
    ['provider-check', 'topic', '--root', bad],
    { QUORUM_FAULT: 'Ada' },
    true,
  );
  assert.equal(fail.status, 1);
  const records = readLog(session(bad));
  assert.equal(project(records).calls, 3);
  assert.equal(project(records).totalTurns, 0);
});
