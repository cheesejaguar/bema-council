import { findingEvidence } from './review-council.ts';
import type { ReviewSnapshot } from './review-council.ts';
import { isSeat } from './council.ts';
import type { Ballot, Seat } from './council.ts';

export interface Question {
  to: Seat;
  text: string;
}
export interface Proposal {
  seq: number;
  text: string;
}
export interface Example {
  name: string;
  expected: unknown;
  actual: unknown;
  passed: boolean;
}
export interface Verdict {
  outcome: 'adopt' | 'revise' | 'undecided';
  proposal: Proposal | null;
  ballotSeq: number;
  evidenceSeq: number | null;
  reason: string;
}
export function directives(text: string, speaker: Seat) {
  const lines = text.split('\n');
  const question = lines
    .map((s) => /^@ask (Ada|Lin|Ren) (.{1,240})$/.exec(s))
    .find(Boolean);
  const target = lines
    .map((s) => /^@handoff (Ada|Lin|Ren)$/.exec(s)?.[1])
    .find(Boolean);
  const proposal = lines
    .map((s) => /^@proposal (.{1,240})$/.exec(s)?.[1])
    .find(Boolean);
  return {
    question:
      question && isSeat(question[1]) && question[1] !== speaker
        ? { to: question[1], text: question[2] }
        : undefined,
    to: isSeat(target) && target !== speaker ? target : null,
    proposal,
    fixture: lines.includes('@fixture'),
    check: lines.includes('@check firstOr.length'),
  };
}
export const controlLine = (line: string) =>
  /^@(fixture|handoff (Ada|Lin|Ren)|ask (Ada|Lin|Ren) .{1,240}|proposal .{1,240}|check firstOr\.length)\s*$/.test(
    line,
  );
export function lengthExamples(): Example[] {
  const cases: [string, unknown[], unknown, unknown][] = [
    ['empty', [], 9, 9],
    ['zero', [0], 9, 0],
    ['false', [false], true, false],
  ];
  return cases.map(([name, items, fallback, expected]) => {
    const actual = items.length ? items[0] : fallback;
    return { name, expected, actual, passed: Object.is(expected, actual) };
  });
}
export function verdict(
  proposal: Proposal | null,
  ballots: Ballot[],
  ballotSeq: number,
  evidence: { seq: number; passed: boolean } | null,
  review?: ReviewSnapshot,
): Verdict {
  const votes = (vote: 'adopt' | 'revise') =>
    ballots.filter((b) => b.vote === vote && b.intent === 'abstain').length;
  const base = { proposal, ballotSeq, evidenceSeq: evidence?.seq ?? null };
  if (ballots.some((b) => b.intent !== 'abstain'))
    return {
      ...base,
      outcome: 'undecided',
      reason: 'The arbiter paused with outstanding requests to speak.',
    };
  if (!proposal)
    return {
      ...base,
      outcome: 'undecided',
      reason: review
        ? 'No matching regression was established in the selected files. Limited offline rule; see scope event #1.'
        : 'No proposal was recorded.',
    };
  if (votes('revise') >= 2)
    return {
      ...base,
      outcome: 'revise',
      reason: review?.findings.length
        ? 'Scope event #1. ' +
          findingEvidence(review.findings[0]) +
          ' Confirm the intended behavior.'
        : 'At least two peers requested revision.',
    };
  if (votes('adopt') < 2)
    return {
      ...base,
      outcome: 'undecided',
      reason: 'No two-seat majority on the current proposal.',
    };
  if (proposal.text === 'firstOr.length' && !evidence?.passed)
    return {
      ...base,
      outcome: 'undecided',
      reason: 'The proposed fixture change needs a passing authorized check.',
    };
  return {
    ...base,
    outcome: 'adopt',
    reason: evidence?.passed
      ? 'Two or more peers agree. The recorded length check preserved zero and false and handled an empty list.'
      : 'Two or more peers agree. This is a peer judgment without an executed check.',
  };
}
export function formatVerdict(v: Verdict) {
  return (
    'Verdict  ' +
    v.outcome +
    ' · ' +
    (v.proposal?.text ?? 'no proposal') +
    '\n' +
    v.reason +
    ' [ballots #' +
    v.ballotSeq +
    (v.proposal ? ', proposal #' + v.proposal.seq : '') +
    (v.evidenceSeq ? ', check #' + v.evidenceSeq : '') +
    ']'
  );
}
export class Deadline extends Error {}
// A closed lease discards all further notifications, even from transports that ignore abort.
export async function bounded<T>(
  ms: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Deadline('deadline'));
          controller.abort();
        }, ms);
      }),
      Promise.resolve().then(() => run(controller.signal)),
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
