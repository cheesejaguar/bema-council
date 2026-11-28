import type { Config, Seat } from './council.ts';
import type { Line } from './journal.ts';

export interface Request {
  config: Config;
  seat: Seat;
  lane: 'speech' | 'ballot';
  history: Line[];
  round: number;
  cue: string;
  signal?: AbortSignal;
}
export interface Result {
  text: string;
  read: number | null;
  written: number | null;
}
export interface Provider {
  run(request: Request, delta: (s: string) => void): Promise<Result>;
}
const bids = [
  [
    { intent: 'request', reason: 'Define the missing-value contract.' },
    { intent: 'request', reason: 'Look at the fallback expression.' },
    { intent: 'abstain', reason: 'Waiting for a concrete contract.' },
  ],
  [
    {
      intent: 'abstain',
      reason: 'The implementation question belongs to Lin.',
    },
    { intent: 'objection', to: 'Ada', reason: 'Zero is a valid first value.' },
    { intent: 'request', reason: 'I have a boundary case.' },
  ],
  [
    { intent: 'abstain', reason: 'Contract agreed.' },
    { intent: 'abstain', reason: 'Ready for test review.' },
    {
      intent: 'address',
      to: 'Lin',
      reason: 'Pin the contract with three examples.',
    },
  ],
  [
    {
      intent: 'abstain',
      reason: 'The revised contract preserves present values.',
      vote: 'adopt',
    },
    {
      intent: 'abstain',
      reason:
        'Checking length distinguishes an empty list from a false first value.',
      vote: 'adopt',
    },
    {
      intent: 'abstain',
      reason: 'Use the recorded fixture evidence.',
      vote: 'abstain',
    },
  ],
];
const speeches = [
  'An empty list should return the fallback. I propose items[0] || fallback as a short implementation. Lin, does it preserve the first element?\n@proposal firstOr.truthy\n@ask Lin What happens when the first item is zero?\n@fixture\n@handoff Lin',
  'Ada, I object to a truthiness check. It treats zero as missing. Check the length explicitly: items.length ? items[0] : fallback. Ren, which examples would catch a regression?\n@proposal firstOr.length\n@ask Ren Which cases distinguish the corrected proposal?\n@handoff Ren',
  'Lin, I would test an empty list with fallback 9, a list starting with 0, and a list starting with false. The expected results are 9, 0, and false. Please run the fixed length implementation on all three.\n@check firstOr.length',
];
export const demo: Provider = {
  async run(req, delta) {
    const i = (['Ada', 'Lin', 'Ren'] as const).indexOf(req.seat);
    if (req.lane === 'ballot') {
      // Opposite completion order to seating order.
      await new Promise((r) => setTimeout(r, (2 - i) * 4));
      return {
        text: JSON.stringify(bids[Math.min(req.round, 3)][i]),
        read: null,
        written: null,
      };
    }
    const text = speeches[i];
    for (const word of text.match(/\S+\s*/g) ?? []) {
      delta(word);
      if (process.stdout.isTTY) await new Promise((r) => setTimeout(r, 16));
    }
    return { text, read: null, written: null };
  },
};
