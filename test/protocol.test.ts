import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ballot,
  chooseLocal,
  defaults,
  local,
  prefixes,
  seats,
} from '../src/council.ts';
import { Journal, project, readLog } from '../src/journal.ts';
import { discuss } from '../src/session.ts';
import { demo } from '../src/provider.ts';
import { directives, verdict } from '../src/protocol.ts';
import type { Provider } from '../src/provider.ts';

function temp(t: { after: (f: () => void) => void }) {
  const dir = mkdtempSync(join(tmpdir(), 'quorum-protocol-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function start(dir: string, fixture = true) {
  const j = new Journal(dir);
  j.append({
    type: 'session',
    config: {
      id: randomUUID(),
      mode: 'demo',
      policy: 'local',
      models: defaults,
      fixture,
      prefixes: prefixes(),
      turns: 6,
      calls: 32,
    },
  });
  j.append({ type: 'topic', text: 'Review firstOr' });
  return j;
}
const run = (...args: string[]) =>
  spawnSync(process.execPath, ['src/cli.ts', ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    timeout: 10000,
  });
test('closing votes bind to an exact proposal and check; abstention, ties and unfinished business defer', () => {
  const proposal = { seq: 21, text: 'firstOr.length' },
    proof = { seq: 29, passed: true };
  const votes = seats.map((seat) =>
    ballot(seat, { intent: 'abstain', vote: 'adopt', reason: 'case review' }),
  );
  assert.equal(verdict(proposal, votes, 35, proof).outcome, 'adopt');
  assert.equal(verdict(proposal, votes, 35, null).outcome, 'undecided');
  const split = [
    votes[0],
    ballot('Lin', { intent: 'abstain', vote: 'revise', reason: 'more work' }),
    ballot('Ren', { intent: 'abstain', reason: 'no vote' }),
  ];
  assert.equal(verdict(proposal, split, 35, proof).outcome, 'undecided');
  assert.equal(
    verdict(
      proposal,
      [{ ...split[0], vote: 'revise' }, ...split.slice(1)],
      35,
      proof,
    ).outcome,
    'revise',
  );
  assert.equal(
    verdict(
      proposal,
      [
        ...votes.slice(0, 2),
        { seat: 'Ren', intent: 'objection', reason: 'wait' },
      ],
      35,
      proof,
    ).outcome,
    'undecided',
  );
  assert.throws(() =>
    ballot('Lin', { intent: 'objection', vote: 'adopt', reason: 'invalid' }),
  );
  assert.deepEqual(
    directives('@ask Lin Which boundary fails?', 'Ada').question,
    { to: 'Lin', text: 'Which boundary fails?' },
  );
  assert.equal(directives('@ask Ada self?', 'Ada').question, undefined);
});
test('all six completion orders yield the same tie winner', () => {
  const bids = seats.map((s) =>
    ballot(s, { intent: 'request', reason: 'review' }),
  );
  for (const a of bids)
    for (const b of bids.filter((x) => x !== a)) {
      const c = bids.find((x) => x !== a && x !== b)!;
      assert.equal(
        chooseLocal({
          ballots: [a, b, c],
          invited: null,
          turns: { Ada: 1, Lin: 0, Ren: 0 },
        }).seat,
        'Lin',
      );
    }
});
test('timed-out ballots are logged in roster order and a delayed response cannot acquire the floor', async (t) => {
  const dir = temp(t),
    j = start(dir);
  const provider: Provider = {
    async run(req, delta) {
      if (req.seat === 'Ada') await sleep(90);
      return demo.run(req, delta);
    },
  };
  try {
    await assert.rejects(
      discuss(j, provider, local, undefined, 35),
      /Ada timeout/,
    );
    const batch = j.events.find((e) => e.type === 'ballots');
    assert.deepEqual(batch?.missed, [{ seat: 'Ada', reason: 'timeout' }]);
    const seq = j.events.length;
    await sleep(110);
    assert.equal(j.events.length, seq);
    assert.equal(project(j.events).totalTurns, 0);
  } finally {
    j.close();
  }
});
test('expired speech lease rejects late deltas during the next floor grant', async (t) => {
  const dir = temp(t),
    j = start(dir);
  let prior: ((s: string) => void) | undefined;
  const provider: Provider = {
    async run(req, delta) {
      if (req.lane === 'speech') {
        prior?.('STALE_DELTA');
        prior = delta;
      }
      return demo.run(req, delta);
    },
  };
  try {
    await discuss(j, provider, local);
    prior?.('STALE_DELTA');
    assert.ok(
      !j.events.some((e) => e.type === 'delta' && e.text === 'STALE_DELTA'),
    );
    const end = j.events.at(-1);
    assert.ok(end?.type === 'idle' && end.verdict?.outcome === 'adopt');
    const check = j.events.find((e) => e.type === 'check');
    assert.equal(check?.cases.length, 3);
    assert.equal(end.verdict.evidenceSeq, check?.seq);
    assert.equal(end.verdict.proposal?.seq, check?.proposalSeq);
    const count = j.events.length;
    await discuss(
      j,
      {
        run() {
          throw Error('unexpected call');
        },
      },
      local,
    );
    assert.equal(j.events.length, count);
  } finally {
    j.close();
  }
});
test('saved final ballots finish the decision once without another provider call; replay rejects stale rounds and unsupported versions', (t) => {
  const root = temp(t);
  const result = run('demo', '--allow-fixture', '--root', root);
  assert.equal(result.status, 0, result.stderr);
  const dir = join(root, readdirSync(root)[0]),
    events = readLog(dir);
  const end = events.at(-1)!;
  const file = (seq: number) =>
    join(dir, String(seq).padStart(6, '0') + '.json');
  const expected = readFileSync(file(end.seq), 'utf8');
  rmSync(file(end.seq));
  const resumed = run('resume', dir);
  assert.equal(resumed.status, 0, resumed.stderr);
  assert.equal(readFileSync(file(end.seq), 'utf8'), expected);
  assert.equal(run('resume', dir).status, 0);
  assert.equal(readLog(dir).length, events.length);
  const replay = run('replay', dir);
  assert.equal(replay.status, 0, replay.stderr);
  assert.match(replay.stdout, /Verdict  adopt/);
  const delta = events.find((e) => e.type === 'delta')!;
  writeFileSync(file(delta.seq), JSON.stringify({ ...delta, roundId: 0 }));
  assert.match(run('replay', dir).stderr, /Stale protocol round/);
  writeFileSync(file(delta.seq), JSON.stringify({ ...delta, v: 99 }));
  assert.match(run('replay', dir).stderr, /Invalid event journal/);
});
test('an unapproved fixture check yields no test evidence and no adoption', (t) => {
  const root = temp(t);
  const p = run('demo', '--root', root);
  assert.equal(p.status, 0, p.stderr);
  assert.match(p.stdout, /Verdict  undecided/);
  const e = readLog(join(root, readdirSync(root)[0])).find(
    (e) => e.type === 'check',
  );
  assert.deepEqual(e?.cases, []);
  assert.equal(e?.allowed, false);
});
