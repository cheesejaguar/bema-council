import {
  mkdirSync,
  openSync,
  closeSync,
  fsyncSync,
  writeFileSync,
  readFileSync,
  renameSync,
  unlinkSync,
  readdirSync,
  mkdtempSync,
  lstatSync,
} from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  chooseLocal,
  ballot,
  isSeat,
  seats,
  modelList,
  limits,
} from './council.ts';
import type { Ballot, Config, Seat } from './council.ts';

import { validSnapshot } from './review-council.ts';
import { verdict as decideVerdict } from './protocol.ts';
import type { Example, Proposal, Question, Verdict } from './protocol.ts';
export type Miss = { seat: Seat; reason: 'timeout' | 'invalid' | 'provider' };
export type Usage = {
  estimatedReusableTokens: number;
  reportedRead: number | null;
  reportedWrite: number | null;
};
import { Account, validCaps } from './spend.ts';
import type { Charge } from './spend.ts';
export type Entry =
  | Charge
  | { type: 'session'; config: Config }
  | { type: 'topic'; text: string }
  | {
      type: 'reserved';
      kind: 'ballot' | 'speech' | 'arbitration';
      calls: number;
    }
  | { type: 'ballots'; ballots: Ballot[]; missed?: Miss[] }
  | { type: 'floor'; seat: Seat; reason: string }
  | { type: 'delta'; seat: Seat; text: string }
  | {
      type: 'usage';
      seat: Seat;
      lane: 'ballot' | 'speech';
      prefixBytes: number;
      prefixHash?: string;
      prefixLines?: number;
      usage: Usage;
    }
  | {
      type: 'yield';
      seat: Seat;
      to: Seat | null;
      fixture: boolean;
      question?: Question;
      proposal?: string;
    }
  | { type: 'fixture'; seat: Seat; allowed: boolean; result: string }
  | {
      type: 'check';
      seat: Seat;
      proposalSeq: number;
      allowed: boolean;
      cases: Example[];
    }
  | { type: 'interrupted'; reason: string }
  | { type: 'idle'; reason: string; verdict?: Verdict };
export type Event = Entry & { seq: number; v?: 2; roundId?: number };
export function createSession(root: string) {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const dir = mkdtempSync(join(resolve(root), 'council-'));
  const parent = openSync(resolve(root), 'r');
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
  return dir;
}
export function readLog(
  dir: string,
  load: (path: string) => string = (path) => readFileSync(path, 'utf8'),
): Event[] {
  const files = readdirSync(dir)
    .filter((n) => /^\d{6}\.json$/.test(n))
    .sort();
  let versioned = false;
  return files.map((name, i) => {
    if (name !== filename(i + 1)) throw Error('Gap in event journal.');
    const event = JSON.parse(load(join(dir, name)));
    if (
      event.seq !== i + 1 ||
      ((versioned || event.v !== undefined) && event.v !== 2) ||
      (i > 0 && event.type === 'session') ||
      !kinds.has(event.type) ||
      (i === 0 && event.type !== 'session')
    )
      throw Error('Invalid event journal.');
    if (event.v === 2) versioned = true;
    return event;
  });
}
const kinds = new Set([
  'session',
  'spend-reserved',
  'spend-settled',
  'topic',
  'reserved',
  'ballots',
  'floor',
  'delta',
  'usage',
  'yield',
  'fixture',
  'check',
  'interrupted',
  'idle',
]);
const filename = (seq: number) => String(seq).padStart(6, '0') + '.json';
export class Journal {
  dir: string;
  events: Event[];
  private lock: string;
  private closed = false;
  private storageError?: Error;
  private onEvent: (e: Event) => void;
  constructor(dir: string, onEvent: (e: Event) => void = () => {}) {
    this.dir = resolve(dir);
    if (!lstatSync(this.dir).isDirectory())
      throw Error('Expected a session directory.');
    this.lock = join(dir, '.writer');
    const fd = openSync(this.lock, 'wx', 0o600);
    try {
      try {
        writeFileSync(fd, String(process.pid) + '\n');
      } finally {
        closeSync(fd);
      }
      this.events = readLog(dir);
      this.onEvent = onEvent;
    } catch (e) {
      unlinkSync(this.lock);
      throw e;
    }
  }
  display(event: Event) {
    this.onEvent(event);
  }
  append(entry: Entry) {
    if (this.closed) throw Error('Session writer closed.');
    if (this.storageError) throw this.storageError;
    const seq = this.events.length + 1;
    const previous = this.events.findLast(
      (e) =>
        e.type === 'topic' || (e.type === 'reserved' && e.kind === 'ballot'),
    );
    const roundId =
      entry.type === 'reserved' && entry.kind === 'ballot'
        ? seq
        : entry.type === 'topic' || previous?.type !== 'reserved'
          ? 0
          : previous.seq;
    const event: Event = { ...entry, seq, v: 2, roundId };
    const temp = join(this.dir, '.event-' + randomUUID());
    try {
      const fd = openSync(temp, 'wx', 0o600);
      try {
        writeFileSync(fd, JSON.stringify(event) + '\n');
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(temp, join(this.dir, filename(event.seq)));
      const parent = openSync(this.dir, 'r');
      try {
        fsyncSync(parent);
      } finally {
        closeSync(parent);
      }
    } catch (error) {
      // The rename may already be visible. Only a fresh reader can determine the tail.
      this.storageError =
        error instanceof Error ? error : Error('Journal storage failure.');
      throw this.storageError;
    }
    this.events.push(event);
    this.onEvent(event);
  }
  close() {
    if (this.closed) return;
    unlinkSync(this.lock);
    this.closed = true;
  }
}
export interface Line {
  text: string;
  seq: number;
}
export function project(events: Event[]) {
  const first = events[0];
  if (first?.type !== 'session') throw Error('Missing Quorum session header.');
  const c = first.config;
  if (
    !c ||
    !['demo', 'live', 'review', 'provider-check'].includes(c.mode) ||
    (c.mode === 'provider-check'
      ? !validCaps(c.spend)
      : c.spend !== undefined) ||
    (c.mode === 'review' && (!validSnapshot(c.review) || c.fixture)) ||
    (c.mode !== 'review' && c.review !== undefined) ||
    !['local', 'jev'].includes(c.policy) ||
    (!['live', 'provider-check'].includes(c.mode) && c.policy === 'jev') ||
    typeof c.fixture !== 'boolean' ||
    !Number.isSafeInteger(c.calls) ||
    c.calls < 1 ||
    c.calls > limits.calls ||
    !Number.isSafeInteger(c.turns) ||
    c.turns < 1 ||
    c.turns > limits.turns ||
    !/^[a-f0-9-]{36}$/.test(c.id) ||
    seats.some((s) => typeof c.prefixes?.[s] !== 'string')
  ) {
    throw Error('Invalid session configuration.');
  }
  modelList(c.models);
  const account = c.spend ? new Account(c.spend) : null;
  const turns: Record<Seat, number> = { Ada: 0, Lin: 0, Ren: 0 };
  const history: Line[] = [];
  const peerHistory: Record<Seat, Line[]> = { Ada: [], Lin: [], Ren: [] };
  function publish(line: Line) {
    history.push(line);
    for (const seat of seats) peerHistory[seat].push(line);
  }
  let roundId = 0,
    granted = false;
  let batch: Extract<Event, { type: 'ballots' }> | null = null;
  let decidedBallot: number | undefined;
  let proposal: Proposal | null = null,
    evidence: { seq: number; passed: boolean } | null = null;
  let calls = 0,
    floor: Seat | null = null,
    invited: Seat | null = null,
    speech = '',
    round = 0;
  for (const e of events.slice(1)) {
    if (e.type === 'topic') roundId = 0;
    if (e.type === 'reserved' && e.kind === 'ballot') {
      if (floor) throw Error('Ballot batch opened during speech.');
      roundId = e.seq;
      batch = null;
      granted = false;
    }
    if (e.v === 2 && e.roundId !== roundId)
      throw Error('Stale protocol round at event ' + e.seq);
    switch (e.type) {
      case 'spend-reserved':
      case 'spend-settled':
        if (!account) throw Error('Unexpected spend journal event.');
        account.apply(e);
        break;
      case 'usage':
        if (c.mode === 'provider-check') {
          const count = (n: unknown) =>
            Number.isSafeInteger(n) && Number(n) >= 0;
          if (
            !isSeat(e.seat) ||
            !['speech', 'ballot'].includes(e.lane) ||
            !count(e.prefixBytes) ||
            !count(e.prefixLines) ||
            !/^[0-9a-f]{64}$/.test(e.prefixHash ?? '') ||
            !count(e.usage?.estimatedReusableTokens) ||
            ![e.usage.reportedRead, e.usage.reportedWrite].every(
              (n) => n === null || count(n),
            )
          )
            throw Error('Invalid fixture cache receipt.');
        }
        break;
      case 'topic':
        publish({ seq: e.seq, text: 'USER: ' + e.text });
        round = 0;
        proposal = null;
        evidence = null;
        batch = null;
        granted = false;
        invited = null;
        break;
      case 'reserved':
        if (
          e.calls !== (e.kind === 'ballot' ? seats.length : 1) ||
          calls + e.calls > c.calls
        )
          throw Error('Invalid call reservation.');
        calls += e.calls;
        break;
      case 'ballots': {
        const responding = e.ballots.map((b) => b.seat),
          missing = e.missed ?? [];
        const participants = [...responding, ...missing.map((m) => m.seat)];
        if (
          e.v === 2 &&
          (!roundId ||
            batch ||
            participants.length !== 3 ||
            new Set(participants).size !== 3 ||
            !participants.every(isSeat))
        )
          throw Error('Invalid ballot batch.');
        batch = e;
        for (const b of e.ballots) ballot(b.seat, b);
        for (const b of e.ballots)
          peerHistory[b.seat].push({
            seq: e.seq,
            text: 'YOUR BALLOT: ' + JSON.stringify(b),
          });
        break;
      }
      case 'floor':
        if (floor || !isSeat(e.seat)) throw Error('Conflicting floor grant.');
        if (
          e.v === 2 &&
          (granted ||
            !batch ||
            batch.missed?.length ||
            !batch.ballots.some(
              (b) => b.seat === e.seat && b.intent !== 'abstain',
            ))
        )
          throw Error('Ineligible floor grant.');
        if (
          e.v === 2 &&
          c.policy === 'local' &&
          batch &&
          chooseLocal({ ballots: batch.ballots, invited, turns }).seat !==
            e.seat
        )
          throw Error('Grant disagrees with local policy.');
        granted = true;
        floor = e.seat;
        turns[floor]++;
        speech = '';
        round++;
        break;
      case 'delta':
        if (floor !== e.seat) throw Error('Speech outside floor grant.');
        speech += e.text;
        break;
      case 'yield':
        if (floor !== e.seat) throw Error('Yield outside floor grant.');
        if (
          (e.to != null && !isSeat(e.to)) ||
          (e.question != null && !isSeat(e.question.to))
        )
          throw Error('Invalid yield recipient.');
        publish({ seq: e.seq, text: e.seat + ': ' + speech });
        floor = null;
        invited = e.to ?? e.question?.to ?? null;
        if (e.proposal) {
          proposal = { seq: e.seq, text: e.proposal };
          evidence = null;
        }
        if (e.question)
          publish({
            seq: e.seq,
            text:
              'QUESTION ' +
              e.seat +
              ' → ' +
              e.question.to +
              ': ' +
              e.question.text,
          });
        break;
      case 'fixture':
        if (floor !== e.seat || e.allowed !== c.fixture)
          throw Error('Invalid fixture permission record.');
        publish({ seq: e.seq, text: 'HOST fixture: ' + e.result });
        break;
      case 'check':
        if (
          floor !== e.seat ||
          e.proposalSeq !== proposal?.seq ||
          proposal.text !== 'firstOr.length' ||
          e.allowed !== c.fixture
        )
          throw Error('Invalid check provenance.');
        const expected = [
          ['empty', 9],
          ['zero', 0],
          ['false', false],
        ];
        if (
          !Array.isArray(e.cases) ||
          (e.allowed ? e.cases.length !== 3 : e.cases.length !== 0) ||
          e.cases.some(
            (x, i) =>
              x.name !== expected[i][0] ||
              x.expected !== expected[i][1] ||
              x.passed !== Object.is(x.actual, x.expected),
          )
        )
          throw Error('Invalid recorded fixture examples.');
        evidence = {
          seq: e.seq,
          passed: e.allowed && e.cases.every((x) => x.passed),
        };
        publish({
          seq: e.seq,
          text: 'HOST check #' + e.seq + ' ' + JSON.stringify(e.cases),
        });
        break;
      case 'idle':
        if (e.verdict && batch && decidedBallot === batch.seq)
          throw Error('Duplicate verdict for the closing ballot.');
        if (
          e.verdict &&
          (!batch ||
            batch.missed?.length ||
            !isDeepStrictEqual(
              e.verdict,
              decideVerdict(
                proposal,
                batch.ballots,
                batch.seq,
                evidence,
                c.review,
              ),
            ))
        )
          throw Error(
            'Decision record does not match the ballots and evidence.',
          );
        if (e.verdict && batch) decidedBallot = batch.seq;
        break;
      case 'interrupted':
        floor = null;
        invited = null;
        break;
    }
  }
  return {
    config: first.config,
    proposal,
    evidence,
    roundId,
    batch,
    turns,
    calls,
    floor,
    invited,
    history,
    peerHistory,
    round,
    totalTurns: seats.reduce((n, s) => n + turns[s], 0),
  };
}
