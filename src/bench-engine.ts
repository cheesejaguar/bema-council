import { performance } from 'node:perf_hooks';
import { arms, digest, ensure } from './bench-input.ts';
import type {
  Arm,
  Finding,
  Script,
  Settings,
  Suite,
  Task,
} from './bench-input.ts';

type Event = {
  seq: number;
  seat: number;
  phase: string;
  inputHash: string;
  output: unknown;
  inputTokens: number;
  outputTokens: number;
  microUsd: number;
  simulatedMs: number;
};
type Link = {
  event: number;
  parent: number | null;
  seat: number;
  id: string;
  before: 'active' | 'dropped' | 'absent';
  after: 'active' | 'dropped';
  action: 'drop' | 'restore' | 'introduce';
  reason: string;
};
type Packet = Pick<Task, 'contract' | 'before' | 'after'>;
type Verdict = {
  status: 'findings' | 'abstain' | 'invalid' | 'timeout';
  adopted: Finding[];
};
const units = (v: unknown) =>
  Math.ceil(Buffer.byteLength(JSON.stringify(v), 'utf8') / 4);
function call(
  seat: number,
  phase: string,
  input: unknown,
  output: unknown,
  prices: Settings['prices'],
): Event {
  const inputTokens = units(input),
    outputTokens = units(output);
  return {
    seq: 0,
    seat,
    phase,
    inputHash: digest(JSON.stringify(input)),
    output,
    inputTokens,
    outputTokens,
    microUsd:
      inputTokens * prices.inputMicroUsd + outputTokens * prices.outputMicroUsd,
    simulatedMs: 8 + Math.ceil(inputTokens / 12) + Math.ceil(outputTokens / 4),
  };
}
function ordered<T extends { id: string }>(set: T[], seed: number) {
  return [...set].sort((a, b) =>
    digest(seed + '|' + a.id).localeCompare(digest(seed + '|' + b.id)),
  );
}
function privateCheck(own: string[], edits: string[]) {
  const current = new Set(own);
  for (const id of edits) {
    if (id.startsWith('-')) current.delete(id.slice(1));
    else current.add(id);
  }
  return [...current];
}
function adjudicate(candidates: Finding[], fault: Script['fault']): unknown {
  if (fault === 'timeout') return null;
  if (fault === 'malformed')
    return { status: 'findings', adopted: 'unreadable' };
  return {
    status: candidates.length ? 'findings' : 'abstain',
    adopted: candidates,
  };
}
function decode(raw: unknown, allowed: Finding[]): Verdict {
  if (raw === null) return { status: 'timeout', adopted: [] };
  const v = raw as Verdict;
  if (
    v &&
    Array.isArray(v.adopted) &&
    v.status === (v.adopted.length ? 'findings' : 'abstain') &&
    v.adopted.every((f) => allowed.includes(f))
  )
    return v;
  return { status: 'invalid', adopted: [] };
}
function account(events: Event[], settings: Settings, parallel: boolean) {
  const { caps } = settings;
  const tokens = events.reduce((s, e) => s + e.inputTokens + e.outputTokens, 0);
  const microUsd = events.reduce((s, e) => s + e.microUsd, 0);
  const batches = ['private', 'self-check'];
  let simulatedMs = 0;
  for (const e of events)
    if (!parallel || !batches.includes(e.phase)) simulatedMs += e.simulatedMs;
  if (parallel)
    for (const phase of batches)
      simulatedMs += Math.max(
        0,
        ...events.filter((e) => e.phase === phase).map((e) => e.simulatedMs),
      );
  ensure(
    events.length <= caps.calls &&
      tokens <= caps.tokens &&
      microUsd <= caps.microUsd &&
      simulatedMs <= caps.deadlineMs,
    'out-of-budget run refused (calls, tokens, simulated cost or deadline)',
  );
  for (const seat of [-1, 0, 1, 2]) {
    const used = events
      .filter((e) => e.seat === seat)
      .reduce((s, e) => s + e.inputTokens + e.outputTokens, 0);
    ensure(
      used <= (seat === -1 ? caps.finalTokens : caps.seatTokens),
      'out-of-budget run refused (seat or evaluator)',
    );
  }
  return {
    calls: events.length,
    inputTokens: events.reduce((s, e) => s + e.inputTokens, 0),
    outputTokens: events.reduce((s, e) => s + e.outputTokens, 0),
    microUsd,
    simulatedMs,
  };
}
function packet(t: Task): Packet {
  return { contract: t.contract, before: t.before, after: t.after };
}
function firstPass(t: Task, s: Script, settings: Settings) {
  const start = performance.now();
  let firstSeatMs = 0;
  const events = s.initial.map((ids, i) => {
    const event = call(
      i,
      'private',
      {
        model: settings.model,
        prompt: 'Find a material contract change with source evidence.',
        packet: packet(t),
        seat: i,
      },
      ids,
      settings.prices,
    );
    if (i === 0) firstSeatMs = performance.now() - start;
    return event;
  });
  return { ids: s.initial.map((ids) => [...ids]), events, firstSeatMs };
}
function runArm(
  arm: Arm,
  t: Task,
  s: Script,
  settings: Settings,
  first: ReturnType<typeof firstPass>,
) {
  const prices = settings.prices,
    source = packet(t);
  const seats = arm === 'single' || arm === 'two-pass' ? 1 : 3;
  const initial = first.ids.slice(0, seats),
    events = structuredClone(first.events.slice(0, seats)),
    links: Link[] = [];
  const dispositions = new Map<string, 'active' | 'dropped'>(
    initial.flat().map((id) => [id, 'active']),
  );
  const toFindings = (ids: string[]) =>
    ordered(
      [...new Set(ids)].map((id) => s.candidates.find((f) => f.id === id)!),
      settings.seed,
    );
  let nominated = initial.flat();
  if (arm === 'council') {
    const order = [
      ...s.turns.map((t) => t.seat),
      ...[0, 1, 2].filter((i) => !s.turns.some((turn) => turn.seat === i)),
    ];
    for (const seat of order) {
      const turn = s.turns.find((a) => a.seat === seat);
      const input = {
        model: settings.model,
        source,
        initial,
        discussion: [...links],
        floor: seat,
      };
      events.push(
        call(seat, 'floor', input, turn ?? { action: 'abstain' }, prices),
      );
      if (turn) {
        const previous = links.findLast((l) => l.id === turn.id);
        const parent =
          previous?.event ??
          (initial.findIndex((ids) => ids.includes(turn.id)) + 1 || null);
        const before = dispositions.get(turn.id) ?? 'absent';
        const after = turn.action === 'drop' ? 'dropped' : 'active';
        links.push({ ...turn, event: events.length, parent, before, after });
        dispositions.set(turn.id, after);
      }
    }
    nominated = [...dispositions]
      .filter(([, v]) => v === 'active')
      .map(([id]) => id);
  } else if (arm === 'independent' || arm === 'two-pass') {
    nominated = [];
    for (let seat = 0; seat < seats; seat++) {
      const own = initial[seat];
      const result = privateCheck(own, s.self[seat]);
      events.push(
        call(
          seat,
          'self-check',
          { model: settings.model, source, own },
          result,
          prices,
        ),
      );
      nominated.push(...result);
    }
  } else if (arm === 'best-of-three') {
    // Select one complete review using evidence count, then a seeded content hash. No answer key.
    const reviews = initial
      .map((ids) => toFindings(ids))
      .sort(
        (a, b) =>
          b.length - a.length ||
          digest(settings.seed + JSON.stringify(a)).localeCompare(
            digest(settings.seed + JSON.stringify(b)),
          ),
      );
    events.push(call(-1, 'select', { source, reviews }, reviews[0], prices));
    nominated = reviews[0].map((f) => f.id);
  }
  const candidates = toFindings(nominated);
  const finalInput = {
    model: settings.evaluator,
    prompt: 'Return supported submitted findings or explicitly abstain.',
    source,
    candidates,
  };
  const raw = adjudicate(candidates, s.fault);
  events.push(call(-1, 'final', finalInput, raw, prices));
  events.forEach((e, i) => (e.seq = i + 1));
  const usage = account(events, settings, seats > 1);
  return {
    arm,
    task: t.id,
    group: t.group,
    family: t.family,
    contextHash: digest(JSON.stringify(source)),
    initial,
    links,
    events,
    verdict: decode(raw, candidates),
    usage,
  };
}
export type Trial = ReturnType<typeof runArm>;
export function runSuite(suite: Suite) {
  const trials: Trial[] = [],
    timings: {
      task: string;
      arm: Arm;
      branchMs: number;
      chargedFirstMs: number;
      wallMs: number;
    }[] = [];
  let actualFirstMs = 0,
    chargedMicroUsd = 0,
    executedMicroUsd = 0;
  const start = performance.now();
  for (const [index, t] of suite.tasks.entries()) {
    const s = suite.scripts[t.id],
      firstStart = performance.now();
    const first = firstPass(t, s, suite.settings);
    const firstMs = performance.now() - firstStart;
    actualFirstMs += firstMs;
    executedMicroUsd += first.events.reduce((sum, e) => sum + e.microUsd, 0);
    const shift = (suite.settings.seed + index) % arms.length;
    for (const arm of [...arms.slice(shift), ...arms.slice(0, shift)]) {
      const branchStart = performance.now();
      const trial = runArm(arm, t, s, suite.settings, first);
      const branchMs = performance.now() - branchStart;
      const chargedFirstMs =
        trial.initial.length === 1 ? first.firstSeatMs : firstMs;
      timings.push({
        task: t.id,
        arm,
        branchMs,
        chargedFirstMs,
        wallMs: chargedFirstMs + branchMs,
      });
      trials.push(trial);
      chargedMicroUsd += trial.usage.microUsd;
      executedMicroUsd += trial.events
        .filter((e) => e.phase !== 'private')
        .reduce((sum, e) => sum + e.microUsd, 0);
      ensure(
        chargedMicroUsd <= suite.settings.caps.totalMicroUsd,
        'out-of-budget run refused (suite ceiling)',
      );
    }
  }
  return {
    trials,
    simulated: { chargedMicroUsd, executedMicroUsd },
    measured: {
      kind: 'local-harness-monotonic-ms',
      elapsedMs: performance.now() - start,
      actualFirstMs,
      timings,
    },
  };
}
