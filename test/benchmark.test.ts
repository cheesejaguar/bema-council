import test from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  copyFileSync,
  readFileSync,
  writeFileSync,
  readdirSync,
  mkdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { bundled, loadSuite, arms } from '../src/bench-input.ts';
import { runSuite } from '../src/bench-engine.ts';
import { report, score } from '../src/bench-report.ts';

const suite = loadSuite(),
  run = runSuite(suite);
const result = report(suite, run.trials);
const cli = (...args: string[]) =>
  spawnSync(process.execPath, [join(bundled, 'cli.ts'), 'benchmark', ...args], {
    encoding: 'utf8',
    env: {},
    timeout: 15000,
  });
function workspace(fn: (dir: string) => void) {
  const dir = mkdtempSync(join(tmpdir(), 'quorum-bench-test-'));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const json = (path: string) => JSON.parse(readFileSync(path, 'utf8'));
function change(dir: string, file: string, fn: (data: any) => void) {
  const path = join(dir, file);
  const data = json(path);
  fn(data);
  writeFileSync(path, JSON.stringify(data));
}
function copySuite(dir: string) {
  for (const key of ['tasks', 'gold', 'scripts', 'settings'])
    copyFileSync(
      join(bundled, 'bench-' + key + '.json'),
      join(dir, 'bench-' + key + '.json'),
    );
}
test('forked arms share private outputs, configuration, final adjudicator and source; independent peers cannot inspect other seats', () => {
  for (const t of suite.tasks) {
    const pair = run.trials.filter((r) => r.task === t.id);
    assert.equal(pair.length, arms.length);
    const council = pair.find((r) => r.arm === 'council')!,
      independent = pair.find((r) => r.arm === 'independent')!;
    assert.deepEqual(
      council.events.slice(0, 3),
      independent.events.slice(0, 3),
    );
    assert.equal(council.contextHash, independent.contextHash);
    assert.equal(council.usage.calls, 7);
    assert.equal(independent.usage.calls, 7);
    assert.deepEqual(
      independent.events.map((e) => e.phase),
      [
        'private',
        'private',
        'private',
        'self-check',
        'self-check',
        'self-check',
        'final',
      ],
    );
    assert.deepEqual(independent.links, []);
    if (t.id === 'empty')
      assert.deepEqual(council.events.at(-1), independent.events.at(-1));
  }
  const alternate = structuredClone(suite);
  alternate.scripts.closed.initial[2] = ['loses-owner'];
  const original = run.trials.find(
    (r) => r.arm === 'independent' && r.task === 'closed',
  )!;
  const changed = runSuite(alternate).trials.find(
    (r) => r.arm === 'independent' && r.task === 'closed',
  )!;
  for (const i of [0, 1, 3, 4])
    assert.deepEqual(original.events[i], changed.events[i]);
  assert.notEqual(original.events[5].inputHash, changed.events[5].inputHash);
  const blind = structuredClone(suite);
  blind.answers.zero = [];
  assert.deepEqual(runSuite(blind).trials, run.trials);
  assert.deepEqual(report(suite, runSuite(suite).trials), result);
});
test('score distinguishes losses, linked rescues, new findings, false adoptions, clean abstention, malformed verdict and timeout', () => {
  const row = (id: string, arm = 'council') =>
    result.rows.find((r) => r.task === id && r.arm === arm)!;
  assert.deepEqual(row('zero').lost, ['zero-count']);
  assert.equal(row('zero').success, false);
  assert.equal(row('zero', 'independent').success, true);
  assert.deepEqual(row('minute').restored, ['unit-scale']);
  assert.deepEqual(row('minute', 'independent').lost, ['unit-scale']);
  assert.deepEqual(row('edge').retainedIntroductions, ['excluded']);
  assert.deepEqual(row('closed').falseOrigins, [
    { id: 'loses-owner', origin: 'discussion' },
  ]);
  assert.equal(row('empty').status, 'abstain');
  assert.equal(row('empty').success, true);
  assert.equal(row('reply').status, 'invalid');
  assert.equal(row('tick').status, 'timeout');
  for (const a of result.summary) {
    assert.equal(a.tasks, 7);
    assert.equal(a.invalid, 1);
    assert.equal(a.timeouts, 1);
    if (a.arm !== 'council') assert.equal(a.objections, null);
  }
  const trial = run.trials.find(
    (t) => t.task === 'zero' && t.arm === 'independent',
  )!;
  const modified = structuredClone(trial);
  modified.verdict.adopted[0].effect = 'different consequence';
  const scored = score(
    modified,
    suite.answers.zero,
    suite.scripts.zero.candidates,
  );
  assert.deepEqual(scored.missed, ['zero-count']);
  assert.deepEqual(scored.fp, ['zero-count']);
  const paired = result.paired.find((p) => p.baseline === 'independent')!;
  assert.equal(paired.wins, 2);
  assert.equal(paired.losses, 2);
  assert.equal(paired.ties, 3);
});
test('each simulated cap fails closed; charging includes failed calls, evaluator and a full first pass per arm', () => {
  for (const cap of [
    'calls',
    'tokens',
    'microUsd',
    'deadlineMs',
    'seatTokens',
    'finalTokens',
    'totalMicroUsd',
  ] as const) {
    const low = structuredClone(suite);
    low.settings.caps[cap] = 1;
    assert.throws(() => runSuite(low), /out-of-budget/);
  }
  for (const trial of run.trials) {
    assert.ok(trial.usage.microUsd > 0);
    assert.equal(
      trial.usage.microUsd,
      trial.events.reduce(
        (sum, e) =>
          sum +
          e.inputTokens * suite.settings.prices.inputMicroUsd +
          e.outputTokens * suite.settings.prices.outputMicroUsd,
        0,
      ),
    );
  }
  assert.ok(run.simulated.executedMicroUsd < run.simulated.chargedMicroUsd);
  assert.equal(result.accounting.actualProviderCalls, 0);
  assert.equal(result.accounting.actualProviderSpendUsd, 0);
  assert.equal(result.accounting.providerReportedCacheReadTokens, null);
});
test('freeze rejects cross-group repository/family overlap, renamed duplicates, invalid schema and attempts to declare a holdout', () =>
  workspace((dir) => {
    for (const [mutate, error] of [
      [
        (d: any) => (d.tasks[5].family = d.tasks[0].family),
        /cross-split overlap/,
      ],
      [
        (d: any) => (d.tasks[5].repository = d.tasks[0].repository),
        /cross-split overlap/,
      ],
      [
        (d: any) => {
          d.tasks[5].before = d.tasks[0].before.replace('count', 'tries');
          d.tasks[5].after = d.tasks[0].after.replace('count', 'tries');
        },
        /duplicate source overlap/,
      ],
      [(d: any) => (d.tasks[5].id = d.tasks[0].id), /ID overlap/],
      [(d: any) => (d.tasks[5].group = 'holdout'), /development tooling only/],
      [(d: any) => (d.schema = 2), /unsupported schema/],
      [(d: any) => (d.tasks[0].plugin = 'example'), /schema mismatch/],
    ] as const) {
      copySuite(dir);
      change(dir, 'bench-tasks.json', mutate);
      assert.throws(() => loadSuite(dir), error);
    }
    copySuite(dir);
    change(dir, 'bench-scripts.json', (d) => d.scripts.minute.turns.reverse());
    assert.throws(() => loadSuite(dir), /invalid finding transition/);
  }));
test('installed entry point protocol refuses drift, budget failures, paid flags, and tampered ledgers, scores or measurements', () =>
  workspace((dir) => {
    const root = join(dir, 'results');
    mkdirSync(root);
    copySuite(dir);
    const manifest = join(dir, 'pin.json');
    const args = ['--suite', dir, '--manifest', manifest];
    assert.equal(cli('freeze', '--suite', dir, '--out', manifest).status, 0);
    assert.notEqual(cli('freeze', '--suite', dir, '--out', manifest).status, 0);
    const first = cli('run', ...args, '--root', root);
    assert.equal(first.status, 0, first.stderr);
    const path = join(root, readdirSync(root)[0]);
    assert.equal(cli('verify', path, ...args).status, 0);
    const bundledRun = cli('run', '--root', root);
    assert.equal(bundledRun.status, 0, bundledRun.stderr);
    const other = join(
      root,
      readdirSync(root).find((name) => join(root, name) !== path)!,
    );
    for (const file of ['manifest.json', 'report.json', 'ledger.jsonl'])
      assert.deepEqual(
        readFileSync(join(other, file)),
        readFileSync(join(path, file)),
      );
    for (const file of [
      'report.json',
      'ledger.jsonl',
      'timings.json',
      'manifest.json',
    ]) {
      const f = join(path, file),
        old = readFileSync(f);
      writeFileSync(f, '{}\n');
      assert.notEqual(cli('verify', path, ...args).status, 0, file);
      writeFileSync(f, old);
    }
    change(dir, 'bench-settings.json', (d) => d.seed++);
    const drift = cli('run', ...args, '--root', root);
    assert.match(drift.stderr, /frozen manifest mismatch/);
    change(dir, 'bench-settings.json', (d) => (d.caps.calls = 1));
    const small = join(dir, 'small.json');
    assert.equal(cli('freeze', '--suite', dir, '--out', small).status, 0);
    const over = cli(
      'run',
      '--suite',
      dir,
      '--manifest',
      small,
      '--root',
      root,
    );
    assert.notEqual(over.status, 0);
    assert.match(over.stderr, /out-of-budget/);
    assert.notEqual(cli('run', '--live', '--root', root).status, 0);
    assert.notEqual(cli('run', '--suite', dir, '--root', root).status, 0);
    assert.equal(readdirSync(root).length, 2);
  }));
