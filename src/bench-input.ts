import { createHash } from 'node:crypto';
import {
  openSync,
  readFileSync,
  closeSync,
  constants,
  fstatSync,
} from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

export const bundled = dirname(fileURLToPath(import.meta.url));
export const arms = [
  'council',
  'independent',
  'single',
  'best-of-three',
  'two-pass',
] as const;
export type Arm = (typeof arms)[number];
export type Finding = {
  id: string;
  line: number;
  excerpt: string;
  effect: string;
};
export type Gold = Finding & {
  category: 'correctness' | 'reliability';
  severity: 'low' | 'medium' | 'high';
};
export type Task = {
  id: string;
  group: 'development' | 'calibration';
  family: string;
  repository: string;
  contract: string;
  before: string;
  after: string;
};
type Turn = {
  seat: number;
  action: 'drop' | 'restore' | 'introduce';
  id: string;
  reason: string;
};
export type Script = {
  candidates: Finding[];
  initial: string[][];
  self: string[][];
  turns: Turn[];
  fault: 'none' | 'timeout' | 'malformed';
};
export type Settings = {
  schema: 1;
  seed: number;
  model: string;
  evaluator: string;
  caps: {
    calls: number;
    tokens: number;
    microUsd: number;
    deadlineMs: number;
    seatTokens: number;
    finalTokens: number;
    totalMicroUsd: number;
  };
  latencyViewMs: number;
  prices: { inputMicroUsd: number; outputMicroUsd: number };
};
export function ensure(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error('Benchmark: ' + message);
}
export function digest(input: string | Buffer) {
  return createHash('sha256').update(input).digest('hex');
}
export function readBytes(path: string, limit = 1024 * 1024) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    ensure(
      stat.isFile() && stat.size <= limit,
      'expected a bounded regular file',
    );
    const data = readFileSync(fd);
    ensure(data.length <= limit, 'input grew beyond limit');
    return data;
  } finally {
    closeSync(fd);
  }
}
export function readJson(path: string, limit?: number) {
  return JSON.parse(readBytes(path, limit).toString('utf8'));
}
function fields(v: unknown, names: string[]) {
  ensure(
    v &&
      typeof v === 'object' &&
      !Array.isArray(v) &&
      isDeepStrictEqual(Object.keys(v).sort(), [...names].sort()),
    'schema mismatch: expected ' + names.join(', '),
  );
}
function integer(v: unknown, min: number, max: number) {
  return (
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min && v <= max
  );
}
function label(v: unknown) {
  return typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v);
}
function prose(v: unknown) {
  return (
    typeof v === 'string' &&
    v.length > 0 &&
    v.length <= 2048 &&
    !/[\x00-\x08\x0b-\x1f\x7f]/.test(v)
  );
}
function validFinding(f: Finding, t: Task) {
  fields(f, ['id', 'line', 'excerpt', 'effect']);
  ensure(
    label(f.id) &&
      integer(f.line, 1, 100) &&
      prose(f.effect) &&
      prose(f.excerpt) &&
      t.after.split('\n')[f.line - 1] === f.excerpt,
    'finding requires an exact source span and effect',
  );
}
function unique(list: string[]) {
  return new Set(list).size === list.length;
}
function validateScript(s: Script, t: Task) {
  fields(s, ['candidates', 'initial', 'self', 'turns', 'fault']);
  ensure(
    Array.isArray(s.candidates) && s.candidates.length <= 12,
    'candidate limit',
  );
  s.candidates.forEach((f) => validFinding(f, t));
  const ids = s.candidates.map((f) => f.id);
  ensure(unique(ids), 'duplicate candidate');
  for (const [index, batch] of [s.initial, s.self].entries()) {
    ensure(
      Array.isArray(batch) && batch.length === 3,
      'three private seats required',
    );
    for (const set of batch)
      ensure(
        Array.isArray(set) &&
          set.length <= 12 &&
          unique(set) &&
          set.every(
            (id) =>
              typeof id === 'string' &&
              ids.includes(index === 1 ? id.replace(/^-/, '') : id),
          ),
        'invalid private ballot',
      );
  }
  ensure(Array.isArray(s.turns) && s.turns.length <= 3, 'turn budget');
  const spoken = new Set<number>();
  const state = new Map(s.initial.flat().map((id) => [id, 'active']));
  for (const turn of s.turns) {
    fields(turn, ['seat', 'action', 'id', 'reason']);
    ensure(
      integer(turn.seat, 0, 2) &&
        !spoken.has(turn.seat) &&
        ids.includes(turn.id) &&
        prose(turn.reason),
      'invalid scripted turn',
    );
    spoken.add(turn.seat);
    const prior = state.get(turn.id);
    ensure(
      (turn.action === 'drop' && prior === 'active') ||
        (turn.action === 'restore' && prior === 'dropped') ||
        (turn.action === 'introduce' && !prior),
      'invalid finding transition',
    );
    state.set(turn.id, turn.action === 'drop' ? 'dropped' : 'active');
  }
  ensure(['none', 'timeout', 'malformed'].includes(s.fault), 'unknown fault');
}
function normalizedSource(before: string, after: string) {
  const names = new Map<string, number>();
  const fixed = new Set([
    'return',
    'if',
    'else',
    'true',
    'false',
    'null',
    'undefined',
    'const',
    'let',
    'function',
    'throw',
    'new',
    'typeof',
  ]);
  const tokenize = (source: string) =>
    (
      source.match(
        /'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|[a-zA-Z_$][\w$]*|\d[\d_]*|[^\s]/g,
      ) ?? []
    ).map((token) => {
      if (!/^[a-zA-Z_$]/.test(token) || fixed.has(token)) return token;
      if (!names.has(token)) names.set(token, names.size);
      return ['identifier', names.get(token)];
    });
  return digest(JSON.stringify([tokenize(before), tokenize(after)]));
}
export function loadSuite(dir = bundled) {
  const names = ['tasks', 'gold', 'scripts', 'settings'] as const;
  const hashes: Record<string, string> = {};
  const data = Object.fromEntries(
    names.map((name) => {
      const b = readBytes(join(dir, 'bench-' + name + '.json'));
      hashes[name] = digest(b);
      return [name, JSON.parse(b.toString('utf8'))];
    }),
  );
  fields(data.tasks, ['schema', 'tasks']);
  fields(data.gold, ['schema', 'answers']);
  fields(data.scripts, ['schema', 'scripts']);
  for (const item of Object.values(data))
    ensure(item.schema === 1, 'unsupported schema');
  const tasks: Task[] = data.tasks.tasks,
    answers: Record<string, Gold[]> = data.gold.answers,
    scripts: Record<string, Script> = data.scripts.scripts,
    settings: Settings = data.settings;
  fields(settings, [
    'schema',
    'seed',
    'model',
    'evaluator',
    'caps',
    'latencyViewMs',
    'prices',
  ]);
  fields(settings.caps, [
    'calls',
    'tokens',
    'microUsd',
    'deadlineMs',
    'seatTokens',
    'finalTokens',
    'totalMicroUsd',
  ]);
  fields(settings.prices, ['inputMicroUsd', 'outputMicroUsd']);
  ensure(
    settings.model === 'fixture-reviewer-v1' &&
      settings.evaluator === 'fixture-adjudicator-v1' &&
      integer(settings.seed, 0, 2 ** 31 - 1),
    'unsupported fixture configuration',
  );
  for (const cap of [
    ...Object.values(settings.caps),
    settings.latencyViewMs,
    ...Object.values(settings.prices),
  ])
    ensure(integer(cap, 1, 100000000), 'invalid budget or price');
  ensure(
    settings.latencyViewMs <= settings.caps.deadlineMs,
    'latency view exceeds deadline',
  );
  ensure(
    Array.isArray(tasks) && tasks.length >= 1 && tasks.length <= 64,
    'invalid task count',
  );
  const ids = tasks.map((t) => t.id);
  ensure(unique(ids), 'task ID overlap');
  fields(answers, ids);
  fields(scripts, ids);
  const split = new Map<string, string>(),
    contents = new Set<string>();
  for (const t of tasks) {
    fields(t, [
      'id',
      'group',
      'family',
      'repository',
      'contract',
      'before',
      'after',
    ]);
    ensure(
      [t.id, t.family, t.repository].every(label) &&
        ['development', 'calibration'].includes(t.group) &&
        [t.contract, t.before, t.after].every(prose),
      'invalid task or split (development tooling only)',
    );
    const content = normalizedSource(t.before, t.after);
    ensure(!contents.has(content), 'duplicate source overlap');
    contents.add(content);
    for (const k of ['repo:' + t.repository, 'family:' + t.family]) {
      ensure(
        !split.has(k) || split.get(k) === t.group,
        'cross-split overlap: ' + k,
      );
      split.set(k, t.group);
    }
    validateScript(scripts[t.id], t);
    const gold = answers[t.id];
    ensure(Array.isArray(gold) && gold.length <= 12, 'invalid rubric');
    gold.forEach(({ category, severity, ...finding }) => {
      ensure(
        ['correctness', 'reliability'].includes(category) &&
          ['low', 'medium', 'high'].includes(severity),
        'invalid rubric category or severity',
      );
      validFinding(finding, t);
    });
    ensure(unique(gold.map((f) => f.id)), 'duplicate rubric issue');
  }
  const code = Object.fromEntries(
    [
      'bench-input.ts',
      'bench-engine.ts',
      'bench-report.ts',
      'benchmark.ts',
    ].map((name) => [name, digest(readBytes(join(bundled, name)))]),
  );
  const manifest = {
    schema: 1,
    purpose: 'synthetic-development-only',
    arms,
    hashes,
    code,
    taskCount: tasks.length,
  };
  return { tasks, answers, scripts, settings, manifest };
}
export type Suite = ReturnType<typeof loadSuite>;
export function verifyManifest(suite: Suite, file: string) {
  ensure(
    isDeepStrictEqual(readJson(file), suite.manifest),
    'frozen manifest mismatch; run refused',
  );
}
