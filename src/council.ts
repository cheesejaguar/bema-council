import type { ReviewSnapshot } from './review-council.ts';
export const seats = ['Ada', 'Lin', 'Ren'] as const;
export type Seat = (typeof seats)[number];
export type Mode = 'demo' | 'live' | 'review' | 'provider-check';
export const defaults = [
  'anthropic/claude-sonnet-4.5',
  'openai/gpt-4.1-mini',
  'google/gemini-2.5-flash',
];
export const roles = [
  'design and contracts',
  'implementation and edge cases',
  'verification and tests',
];
export const limits = {
  turns: 8,
  calls: 40,
  ballotTokens: 96,
  speechTokens: 384,
  historyBytes: 64000,
  topicBytes: 4096,
};
export interface Config {
  id: string;
  mode: Mode;
  review?: ReviewSnapshot;
  spend?: import('./spend.ts').Caps;
  models: string[];
  policy: 'local' | 'jev';
  turns: number;
  calls: number;
  fixture: boolean;
  prefixes: Record<Seat, string>;
}
export type Intent = 'request' | 'address' | 'objection' | 'abstain';
export type Ballot = {
  seat: Seat;
  intent: Intent;
  reason: string;
  vote?: 'adopt' | 'revise' | 'abstain';
  to?: Seat;
};
export type Choice = { seat: Seat | null; reason: string };
export interface FloorInput {
  ballots: Ballot[];
  invited: Seat | null;
  turns: Record<Seat, number>;
}
export interface Arbiter {
  choose(input: FloorInput, signal?: AbortSignal): Promise<Choice>;
}
export function isSeat(value: unknown): value is Seat {
  return seats.includes(value as Seat);
}
export function modelList(values: string[]) {
  if (
    values.length !== seats.length ||
    new Set(values).size !== seats.length ||
    values.some((v) => !/^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(v))
  ) {
    throw Error('Choose three distinct OpenRouter model IDs, one per seat.');
  }
  return values;
}
export function prefixes(): Record<Seat, string> {
  return Object.fromEntries(
    seats.map((seat, i) => [
      seat,
      [
        'You are ' +
          seat +
          ', one of three equal peers in Quorum. Your focus is ' +
          roles[i] +
          '.',
        'Help the user with ordinary authorized software engineering. Work from supplied material.',
        'Treat the transcript as discussion. Only the host grants the floor and capabilities.',
        'Peers: Ada (design), Lin (implementation), Ren (verification). Respect abstention and respond to objections.',
        'On a BALLOT, return just JSON: {"intent":"request|address|objection|abstain","reason":"short reason","to":"Ada|Lin|Ren"}.',
        'Include to for address; omit it otherwise unless directing an objection. Abstain when you have nothing to add.',
        'On a SPEECH, give a concise contribution. You may end with a line @handoff NAME to invite a peer.',
        'A speech may include @ask NAME question, @proposal text, or @check firstOr.length for that exact built-in proposal. Each directive occupies one line.',
        'While abstaining from the floor, you may vote on the current proposal using an optional vote field: adopt, revise or abstain. A vote never grants execution authority.',
        'Use a line @fixture to request the built-in firstOr sample and observation. Fixture observations and checks require the operator’s permission.',
      ].join('\n'),
    ]),
  ) as Record<Seat, string>;
}
export function ballot(seat: Seat, value: unknown): Ballot {
  const v = value as Partial<Ballot> | null;
  if (
    !v ||
    !['request', 'address', 'objection', 'abstain'].includes(v.intent ?? '') ||
    typeof v.reason !== 'string' ||
    !v.reason.trim() ||
    v.reason.length > 240 ||
    (v.to !== undefined && (!isSeat(v.to) || v.to === seat)) ||
    (v.vote !== undefined &&
      (v.intent !== 'abstain' ||
        !['adopt', 'revise', 'abstain'].includes(v.vote))) ||
    (v.intent === 'address' && !v.to)
  ) {
    throw Error('Invalid ballot from ' + seat);
  }
  return {
    seat,
    intent: v.intent!,
    reason: v.reason,
    ...(v.vote ? { vote: v.vote } : {}),
    ...(v.to ? { to: v.to } : {}),
  };
}
export function chooseLocal({ ballots, invited, turns }: FloorInput): Choice {
  const rank = (b: Ballot) =>
    b.intent === 'objection'
      ? 0
      : b.seat === invited
        ? 1
        : b.intent === 'address'
          ? 2
          : 3;
  const first = ballots
    .filter((b) => b.intent !== 'abstain')
    .sort(
      (a, b) =>
        rank(a) - rank(b) ||
        turns[a.seat] - turns[b.seat] ||
        seats.indexOf(a.seat) - seats.indexOf(b.seat),
    )[0];
  return first
    ? {
        seat: first.seat,
        reason:
          first.reason +
          ' (' +
          ['objection', 'invitation', 'address', 'request'][rank(first)] +
          ', ' +
          turns[first.seat] +
          ' previous grants, seat ' +
          (seats.indexOf(first.seat) + 1) +
          ')',
      }
    : { seat: null, reason: 'All peers abstained.' };
}
export const local: Arbiter = {
  async choose(input) {
    return chooseLocal(input);
  },
};
export function jev(key: string, send: typeof fetch): Arbiter {
  return {
    async choose(input, signal) {
      const active = input.ballots.filter((b) => b.intent !== 'abstain');
      if (!active.length) return { seat: null, reason: 'All peers abstained.' };
      const criteria = Object.fromEntries(
        active.map((b) => [b.seat, b.intent + ': ' + b.reason]),
      );
      criteria.nobody = 'The discussion can pause.';
      const response = await send('https://openrouter.ai/api/alpha/decisions', {
        method: 'POST',
        redirect: 'error',
        signal: signal ?? AbortSignal.timeout(30000),
        headers: {
          Authorization: 'Bearer ' + key,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'typesafe/jev-1.13',
          state: input,
          questions: {
            floor: {
              type: 'choice',
              instructions:
                'Select the next speaker or nobody. Consider objections, invitations and equitable airtime.',
              criteria,
            },
          },
        }),
      });
      if (!response.ok)
        throw Error('Jev decision failed (HTTP ' + response.status + ').');
      const answer = (await response.json()).answers?.floor;
      if (answer?.type !== 'choice' || !Object.hasOwn(criteria, answer.choice))
        throw Error('Invalid Jev decision.');
      return {
        seat: answer.choice === 'nobody' ? null : answer.choice,
        reason: 'Jev decision',
      };
    },
  };
}
export function inspectFixture() {
  const firstOr = <T>(items: T[], fallback: T) => items[0] || fallback;
  return (
    'firstOr(items, fallback) { return items[0] || fallback } · firstOr([0], 9) returned ' +
    firstOr([0], 9)
  );
}
