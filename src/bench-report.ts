import { isDeepStrictEqual } from 'node:util';
import { arms } from './bench-input.ts';
import type { Arm, Finding, Gold, Suite, Task } from './bench-input.ts';
import type { Trial } from './bench-engine.ts';

const distinct = (ids: string[]) => [...new Set(ids)].sort();
const ratio = (n: number, d: number) => (d ? n / d : null);
const quantile = (values: number[], q: number) =>
  values.length
    ? [...values].sort((a, b) => a - b)[Math.ceil(q * values.length) - 1]
    : null;
export function score(trial: Trial, gold: Gold[], candidates: Finding[]) {
  const truth = (f: Finding) =>
    gold.some(
      (g) =>
        g.id === f.id &&
        g.line === f.line &&
        g.excerpt === f.excerpt &&
        g.effect === f.effect,
    );
  const groundedIds = new Set(candidates.filter(truth).map((f) => f.id));
  const initial = distinct(
    trial.initial.flat().filter((id) => groundedIds.has(id)),
  );
  const { status, adopted } = trial.verdict;
  const tp = distinct(adopted.filter(truth).map((f) => f.id)),
    fp = distinct(adopted.filter((f) => !truth(f)).map((f) => f.id));
  const missed = gold.filter((f) => !tp.includes(f.id)).map((f) => f.id);
  const dropped = distinct(
    trial.links
      .filter((l) => l.after === 'dropped' && groundedIds.has(l.id))
      .map((l) => l.id),
  );
  const restored = distinct(
    trial.links
      .filter(
        (l) =>
          l.action === 'restore' &&
          l.before === 'dropped' &&
          trial.links.some(
            (p) => p.event === l.parent && p.after === 'dropped',
          ) &&
          tp.includes(l.id),
      )
      .map((l) => l.id),
  );
  const introduced = distinct(
    trial.links
      .filter((l) => l.action === 'introduce' && groundedIds.has(l.id))
      .map((l) => l.id),
  );
  const invalid = status === 'invalid' || status === 'timeout',
    abstain = status === 'abstain';
  return {
    task: trial.task,
    group: trial.group,
    family: trial.family,
    goldJudgments: gold.map((f) => ({
      id: f.id,
      category: f.category,
      severity: f.severity,
      detected: tp.includes(f.id),
    })),
    arm: trial.arm,
    status,
    success:
      !invalid &&
      (gold.length
        ? status === 'findings' && !fp.length && !missed.length
        : abstain),
    clean: !gold.length,
    tp,
    fp,
    missed,
    initialCorrect: initial,
    lost: initial.filter((id) => !tp.includes(id)),
    dropped,
    restored,
    introduced,
    retainedIntroductions: introduced.filter((id) => tp.includes(id)),
    falseOrigins: fp.map((id) => ({
      id,
      origin: trial.initial.flat().includes(id)
        ? 'private'
        : trial.links.some((l) => l.id === id)
          ? 'discussion'
          : 'self-check-or-final',
    })),
    usage: trial.usage,
  };
}
type Row = ReturnType<typeof score>;
function aggregate(rows: Row[], arm: Arm, latencyMs: number) {
  const sum = (f: (row: Row) => number) => rows.reduce((s, r) => s + f(r), 0);
  const pass = rows.filter((r) => r.success).length,
    clean = rows.filter((r) => r.clean),
    tp = sum((r) => r.tp.length),
    fp = sum((r) => r.fp.length),
    fn = sum((r) => r.missed.length);
  const lost = sum((r) => r.lost.length),
    initial = sum((r) => r.initialCorrect.length),
    restored = sum((r) => r.restored.length),
    dropped = sum((r) => r.dropped.length),
    introduced = sum((r) => r.introduced.length),
    retained = sum((r) => r.retainedIntroductions.length);
  const microUsd = sum((r) => r.usage.microUsd),
    durations = rows.map((r) => r.usage.simulatedMs);
  const avgDefined = (values: (number | null)[]) => {
    const ns = values.filter((n): n is number => n !== null);
    return ratio(
      ns.reduce((a, b) => a + b, 0),
      ns.length,
    );
  };
  return {
    arm,
    tasks: rows.length,
    successes: pass,
    successRate: ratio(pass, rows.length),
    abstentions: sum((r) => Number(r.status === 'abstain')),
    invalid: sum((r) => Number(r.status === 'invalid')),
    timeouts: sum((r) => Number(r.status === 'timeout')),
    cleanFalsePositiveTasks: clean.filter((r) => r.fp.length).length,
    cleanTasks: clean.length,
    trueAdopted: tp,
    falseAdopted: fp,
    missed: fn,
    precision: ratio(tp, tp + fp),
    recall: ratio(tp, tp + fn),
    macroPrecision: avgDefined(
      rows.map((r) => ratio(r.tp.length, r.tp.length + r.fp.length)),
    ),
    macroRecall: avgDefined(
      rows.map((r) => ratio(r.tp.length, r.tp.length + r.missed.length)),
    ),
    falseAdoptionRate: ratio(fp, tp + fp),
    lost,
    initialCorrect: initial,
    lossRate: ratio(lost, initial),
    objections:
      arm === 'council'
        ? {
            restored,
            droppedCorrect: dropped,
            rescueRate: ratio(restored, dropped),
            introduced,
            retained,
            retentionRate: ratio(retained, introduced),
          }
        : null,
    simulated: {
      microUsd,
      costPerSuccessMicroUsd: ratio(microUsd, pass),
      medianMs: quantile(durations, 0.5),
      p95Ms: quantile(durations, 0.95),
      successesAtCommonDeadline: sum((r) =>
        Number(r.success && r.usage.simulatedMs <= latencyMs),
      ),
    },
  };
}
// A connected component joins tasks that share either a repository or a template family.
function clusters(tasks: Task[]) {
  const groups: Task[][] = [];
  for (const t of tasks) {
    const joined = [t];
    for (let i = groups.length - 1; i >= 0; i--)
      if (
        groups[i].some(
          (x) => x.repository === t.repository || x.family === t.family,
        )
      )
        joined.push(...groups.splice(i, 1)[0]);
    groups.push(joined);
  }
  return groups;
}
function paired(rows: Row[], tasks: Task[], baseline: Arm, seed: number) {
  const table = tasks.map((t) => {
    const success = (arm: Arm) =>
      rows.find((r) => r.task === t.id && r.arm === arm)!.success;
    return {
      task: t.id,
      council: success('council'),
      baseline: success(baseline),
    };
  });
  const delta = (id: string) => {
    const p = table.find((r) => r.task === id)!;
    return Number(p.council) - Number(p.baseline);
  };
  const groups = clusters(tasks).map((g) => g.map((t) => delta(t.id)));
  let state = seed;
  const samples: number[] = [];
  for (let i = 0; i < 1000; i++) {
    let sum = 0,
      n = 0;
    for (let j = 0; j < groups.length; j++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      const group = groups[Math.floor((state / 4294967296) * groups.length)];
      sum += group.reduce((a, b) => a + b, 0);
      n += group.length;
    }
    samples.push(sum / n);
  }
  return {
    baseline,
    table,
    clusters: groups.length,
    wins: table.filter((r) => r.council && !r.baseline).length,
    losses: table.filter((r) => !r.council && r.baseline).length,
    ties: table.filter((r) => r.council === r.baseline).length,
    difference: table.reduce((a, b) => a + delta(b.task), 0) / table.length,
    descriptiveFixtureBootstrap95: [
      quantile(samples, 0.025),
      quantile(samples, 0.975),
    ],
  };
}
export function report(suite: Suite, trials: Trial[]) {
  const rows = trials.map((t) =>
    score(t, suite.answers[t.task], suite.scripts[t.task].candidates),
  );
  const summarize = (selected: Row[]) =>
    arms.map((arm) =>
      aggregate(
        selected.filter((row) => row.arm === arm),
        arm,
        suite.settings.latencyViewMs,
      ),
    );
  return {
    schema: 1,
    purpose: 'synthetic-development-only',
    evaluator: suite.settings.evaluator,
    accounting: {
      actualProviderCalls: 0,
      actualProviderSpendUsd: 0,
      providerReportedCacheReadTokens: null,
      simulatedTokenRule:
        'ceil(serialized UTF-8 bytes / 4) per input and output',
      simulatedPrices: suite.settings.prices,
      simulatedLatencyViewMs: suite.settings.latencyViewMs,
    },
    rows,
    summary: summarize(rows),
    byGroup: Object.fromEntries(
      [...new Set(rows.map((r) => r.group))].map((group) => [
        group,
        summarize(rows.filter((r) => r.group === group)),
      ]),
    ),
    paired: arms
      .filter((arm) => arm !== 'council')
      .map((arm) => paired(rows, suite.tasks, arm, suite.settings.seed)),
  };
}
export function assertSame(actual: unknown, expected: unknown, label: string) {
  if (!isDeepStrictEqual(actual, expected))
    throw Error('Benchmark replay mismatch: ' + label);
}
