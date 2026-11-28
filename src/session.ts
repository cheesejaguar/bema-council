import { createHash } from 'node:crypto';
import { ballot, inspectFixture, limits, seats } from './council.ts';
import type { Arbiter, Ballot, Seat } from './council.ts';
import { Journal, project } from './journal.ts';
import type { Event, Miss, Usage } from './journal.ts';
import {
  bounded,
  Deadline,
  directives,
  lengthExamples,
  verdict,
} from './protocol.ts';
import type { Provider, Request, Result } from './provider.ts';

export function topic(text: string) {
  if (!text.trim() || Buffer.byteLength(text) > limits.topicBytes)
    throw Error('Enter a topic of 1–4096 bytes.');
  return text.trim();
}
export async function discuss(
  j: Journal,
  provider: Provider,
  arbiter: Arbiter,
  nextRound?: () => Promise<boolean>,
  deadlineMs = 60000,
) {
  const idle = (reason: string) => j.append({ type: 'idle', reason });
  const last = j.events.at(-1);
  if (last?.type === 'idle' && last.reason !== 'Paused by operator.') {
    j.display(last);
    return;
  }
  // A durable batch is a decision checkpoint. In-flight requests have an unknown outcome.
  if (last?.type === 'reserved' || last?.type === 'usage')
    j.append({
      type: 'interrupted',
      reason:
        'Incomplete provider operation discarded. Its reservation is retained.',
    });
  for (;;) {
    const state = project(j.events),
      { config, round } = state;
    if (state.floor) throw Error('Unreleased floor before arbitration.');
    if (state.totalTurns >= config.turns) return idle('Turn budget reached.');
    const tail = j.events.at(-1);
    let batch = tail?.type === 'ballots' ? tail : null;
    const needed =
      (batch ? 0 : seats.length) + 1 + Number(config.policy === 'jev');
    if (state.calls + needed > config.calls)
      return idle('Call budget cannot cover another round.');
    const bytes = (seat: Seat) =>
      state.peerHistory[seat].reduce(
        (n, h) => n + Buffer.byteLength(h.text),
        0,
      );
    if (Math.max(...seats.map(bytes)) > limits.historyBytes)
      return idle('Transcript size limit reached.');
    if (!batch && nextRound && !(await nextRound()))
      return idle('Paused by operator.');
    // Use the identical pre-ballot transcript when resuming a durable batch.
    const history = batch
      ? project(j.events.slice(0, batch.seq - 1)).peerHistory
      : state.peerHistory;
    function request(seat: Seat, lane: Request['lane'], cue: string): Request {
      return { config, seat, lane, history: history[seat], round, cue };
    }
    function record(req: Request, result: Result) {
      const prior = j.events.findLast(
        (e) => e.type === 'usage' && e.seat === req.seat && e.lane === req.lane,
      );
      const fingerprint = (lines: number) =>
        createHash('sha256')
          .update(
            JSON.stringify([
              config.models[seats.indexOf(req.seat)],
              req.seat,
              req.lane,
              config.prefixes[req.seat],
              req.history.slice(0, lines).map((h) => h.text),
            ]),
          )
          .digest('hex');
      const matches =
        prior?.type === 'usage' &&
        prior.prefixLines !== undefined &&
        prior.prefixLines <= req.history.length &&
        prior.prefixHash === fingerprint(prior.prefixLines);
      const usage: Usage = {
        estimatedReusableTokens: matches
          ? Math.floor(prior.prefixBytes / 4)
          : 0,
        reportedRead: result.read,
        reportedWrite: result.written,
      };
      j.append({
        type: 'usage',
        seat: req.seat,
        lane: req.lane,
        prefixHash: fingerprint(req.history.length),
        prefixLines: req.history.length,
        prefixBytes:
          Buffer.byteLength(config.prefixes[req.seat]) +
          req.history.reduce((n, line) => n + Buffer.byteLength(line.text), 0),
        usage,
      });
    }
    if (!batch) {
      j.append({ type: 'reserved', kind: 'ballot', calls: seats.length });
      const complete = await Promise.all(
        seats.map(async (seat) => {
          const suffix = state.proposal
            ? ' Current proposal #' +
              state.proposal.seq +
              ': ' +
              state.proposal.text
            : '';
          const req = request(
            seat,
            'ballot',
            'BALLOT: Decide if you have a contribution. Return the requested JSON.' +
              suffix,
          );
          let result: Result;
          try {
            result = await bounded(deadlineMs, (signal) =>
              provider.run({ ...req, signal }, () => {}),
            );
          } catch (e) {
            return {
              miss: {
                seat,
                reason: e instanceof Deadline ? 'timeout' : 'provider',
              } as Miss,
            };
          }
          try {
            return { req, result, bid: ballot(seat, JSON.parse(result.text)) };
          } catch {
            return { req, result, miss: { seat, reason: 'invalid' } as Miss };
          }
        }),
      );
      const ballots: Ballot[] = [],
        missed: Miss[] = [];
      // Keep the roster order, including failures and intentional abstentions.
      for (const item of complete) {
        if (item.req && item.result) record(item.req, item.result);
        if (item.miss) missed.push(item.miss);
        else if (item.bid) ballots.push(item.bid);
      }
      j.append({ type: 'ballots', ballots, missed });
      batch = j.events.at(-1) as Extract<Event, { type: 'ballots' }>;
    }
    if (batch.missed?.length)
      throw Error(
        'Incomplete ballot quorum: ' +
          batch.missed.map((m) => m.seat + ' ' + m.reason).join(', ') +
          '.',
      );
    const { ballots } = batch;
    if (config.policy === 'jev' && ballots.some((b) => b.intent !== 'abstain'))
      j.append({ type: 'reserved', kind: 'arbitration', calls: 1 });
    const decision = await bounded(Math.min(deadlineMs, 30000), (signal) =>
      arbiter.choose(
        { ballots, invited: state.invited, turns: state.turns },
        signal,
      ),
    );
    if (decision.seat === null) {
      j.append({
        type: 'idle',
        reason: decision.reason,
        verdict: verdict(
          state.proposal,
          ballots,
          batch.seq,
          state.evidence,
          config.review,
        ),
      });
      return;
    }
    const seat = decision.seat,
      bid = ballots.find((b) => b.seat === seat && b.intent !== 'abstain');
    if (!bid) throw Error('Arbiter selected an ineligible speaker.');
    j.append({ type: 'floor', seat, reason: decision.reason });
    const req = request(
      seat,
      'speech',
      'SPEECH: You hold the floor. Your ballot: ' + JSON.stringify(bid),
    );
    j.append({ type: 'reserved', kind: 'speech', calls: 1 });
    const result = await bounded(deadlineMs, (signal) =>
      provider.run({ ...req, signal }, (text) => {
        if (text && !signal.aborted) j.append({ type: 'delta', seat, text });
      }),
    );
    record(req, result);
    const action = directives(result.text, seat);
    if (action.fixture)
      j.append({
        type: 'fixture',
        seat,
        allowed: config.fixture,
        result: config.fixture
          ? inspectFixture()
          : 'Denied by session permission.',
      });
    if (action.check && state.proposal?.text === 'firstOr.length')
      j.append({
        type: 'check',
        seat,
        proposalSeq: state.proposal.seq,
        allowed: config.fixture,
        cases: config.fixture ? lengthExamples() : [],
      });
    j.append({
      type: 'yield',
      seat,
      to: action.to,
      fixture: action.fixture,
      question: action.question,
      proposal: action.proposal,
    });
  }
}
