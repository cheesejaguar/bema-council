import { parseArgs } from 'node:util';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import {
  bundled,
  digest,
  ensure,
  loadSuite,
  readBytes,
  readJson,
  verifyManifest,
} from './bench-input.ts';
import { runSuite } from './bench-engine.ts';
import { assertSame, report } from './bench-report.ts';

const help = `quorum benchmark run [--root DIR] [--suite DIR --manifest FILE]
quorum benchmark verify RUN_DIR [--suite DIR --manifest FILE]
quorum benchmark freeze --out NEW_FILE [--suite DIR]

Default inputs are bundled synthetic development fixtures. No provider is contacted.
Run writes a new private directory beneath --root (default OS temporary directory).
Freeze writes a new exclusive manifest. Verify reruns the same frozen fixture inputs.`;
function save(file: string, data: unknown) {
  writeFileSync(file, JSON.stringify(data, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
}
function validateTiming(
  t: ReturnType<typeof runSuite>['measured'],
  r: ReturnType<typeof runSuite>,
) {
  ensure(
    t.kind === 'local-harness-monotonic-ms' &&
      Array.isArray(t.timings) &&
      t.timings.length === r.trials.length,
    'timing schema or row count',
  );
  const positive = (v: number) => Number.isFinite(v) && v >= 0;
  ensure(
    positive(t.elapsedMs) && positive(t.actualFirstMs),
    'invalid wall clock',
  );
  let summedBranches = 0;
  const shared = new Map<string, number>();
  const oneSeat = new Map<string, number>();
  for (const [i, v] of t.timings.entries()) {
    const row = r.trials[i];
    ensure(
      v.task === row.task &&
        v.arm === row.arm &&
        [v.wallMs, v.chargedFirstMs, v.branchMs].every(positive) &&
        v.wallMs === v.chargedFirstMs + v.branchMs,
      'invalid measured row',
    );
    const prefixes = row.initial.length === 1 ? oneSeat : shared;
    ensure(
      !prefixes.has(v.task) || prefixes.get(v.task) === v.chargedFirstMs,
      'shared first-pass time mismatch',
    );
    prefixes.set(v.task, v.chargedFirstMs);
    summedBranches += v.branchMs;
  }
  ensure(
    [...oneSeat].every(([task, ms]) => ms <= shared.get(task)!),
    'single-seat time exceeds the shared batch',
  );
  ensure(
    Math.abs(
      [...shared.values()].reduce((a, b) => a + b, 0) - t.actualFirstMs,
    ) < 0.00001 && t.elapsedMs + 0.00001 >= t.actualFirstMs + summedBranches,
    'invalid measured totals',
  );
}
export function benchmark(argv: string[]) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log(help);
    return;
  }
  const [action, ...rest] = argv;
  ensure(
    ['freeze', 'run', 'verify'].includes(action),
    'choose freeze, run or verify',
  );
  const {
    values: v,
    positionals,
    tokens,
  } = parseArgs({
    args: rest,
    options: {
      suite: { type: 'string' },
      manifest: { type: 'string' },
      out: { type: 'string' },
      root: { type: 'string' },
    },
    allowPositionals: true,
    tokens: true,
  });
  const names = tokens.flatMap((t) => (t.kind === 'option' ? [t.name] : []));
  ensure(new Set(names).size === names.length, 'repeated option');
  const allowed =
    action === 'freeze'
      ? ['suite', 'out']
      : action === 'run'
        ? ['suite', 'manifest', 'root']
        : ['suite', 'manifest'];
  ensure(
    names.every((n) => allowed.includes(n)) &&
      positionals.length === (action === 'verify' ? 1 : 0),
    'unexpected arguments',
  );
  const suite = loadSuite(v.suite ?? bundled);
  if (action === 'freeze') {
    ensure(v.out, 'freeze requires --out NEW_FILE');
    save(v.out, suite.manifest);
    console.log('Frozen development manifest  ' + resolve(v.out));
    return;
  }
  ensure(
    !v.suite || v.manifest,
    'a custom suite requires an explicit frozen manifest',
  );
  const file = v.manifest ?? join(bundled, 'bench-manifest.json');
  verifyManifest(suite, file);
  const run = runSuite(suite);
  const result = {
    ...report(suite, run.trials),
    manifestSha256: digest(JSON.stringify(suite.manifest)),
    simulatedSuiteUsage: run.simulated,
  };
  const entries = run.trials.map((t) => JSON.stringify(t)).join('\n') + '\n';
  if (action === 'verify') {
    const dir = positionals[0];
    verifyManifest(suite, join(dir, 'manifest.json'));
    assertSame(
      readJson(join(dir, 'report.json'), 16 * 1024 * 1024),
      result,
      'report',
    );
    assertSame(
      readBytes(join(dir, 'ledger.jsonl'), 32 * 1024 * 1024).toString('utf8'),
      entries,
      'ledger',
    );
    validateTiming(readJson(join(dir, 'timings.json')), run);
    console.log(
      'Verified frozen inputs, deterministic ledger and scores, and measurement consistency.',
    );
    return;
  }
  const dir = mkdtempSync(
    join(resolve(v.root ?? tmpdir()), 'quorum-benchmark-'),
  );
  try {
    save(join(dir, 'manifest.json'), suite.manifest);
    save(join(dir, 'report.json'), result);
    writeFileSync(join(dir, 'ledger.jsonl'), entries, {
      flag: 'wx',
      mode: 0o600,
    });
    save(join(dir, 'timings.json'), run.measured);
  } catch (e) {
    rmSync(dir, { recursive: true, force: true });
    throw e;
  }
  console.log('Quorum benchmark · self-authored synthetic fixtures');
  console.log(
    'Arm                Success   Lost   False   Invalid   Timeout   Simulated µUSD',
  );
  for (const s of result.summary) {
    console.log(
      s.arm.padEnd(18) +
        (s.successes + '/' + s.tasks).padEnd(10) +
        String(s.lost).padEnd(7) +
        String(s.falseAdopted).padEnd(8) +
        String(s.invalid).padEnd(10) +
        String(s.timeouts).padEnd(10) +
        s.simulated.microUsd,
    );
  }
  console.log(
    'Measured local harness time  ' +
      run.measured.elapsedMs.toFixed(2) +
      ' ms · provider calls 0 · provider spend USD 0',
  );
  console.log('Run directory  ' + dir);
}
