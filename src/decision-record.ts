import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { project } from './journal.ts';
import type { Event } from './journal.ts';
import type { Seat } from './council.ts';

const statuses = {
  topic: ['opened'],
  proposal: ['recorded'],
  ballot: ['recorded'],
  objection: ['requested', 'floor-granted'],
  evidence: [
    'scope-captured',
    'fallback-finding',
    'fixture-observed',
    'fixture-denied',
  ],
  check: ['comparison-recorded', 'passed', 'failed', 'denied'],
  verdict: ['adopt', 'revise', 'undecided'],
} as const;
type Kind = keyof typeof statuses;
type Status = (typeof statuses)[Kind][number];
type Counts = {
  adopt: number;
  revise: number;
  abstain: number;
  unrecorded: number;
};
type Relation =
  | 'topic'
  | 'ballot'
  | 'proposal'
  | 'replaces'
  | 'request'
  | 'same-turn'
  | 'scope'
  | 'finding'
  | 'decision-check'
  | 'topic-objection'
  | 'topic-evidence'
  | 'topic-comparison';
type Link = { relation: Relation; id: string };
type Node = {
  id: string;
  kind: Kind;
  status: Status;
  links: Link[];
  votes?: Counts;
};
const format = 'quorum-decision',
  version = 1;
const digest = (s: string) => createHash('sha256').update(s).digest('hex');
const link = (relation: Relation, id: string): Link => ({ relation, id });
const optional = (relation: Relation, id: string | undefined) =>
  id ? [link(relation, id)] : [];
const body = (entries: Node[]) => ({ format, version, entries });
function encode(entries: Node[]) {
  const normalized = entries.map((n) => ({
    id: n.id,
    kind: n.kind,
    status: n.status,
    links: n.links.map((l) => ({ relation: l.relation, id: l.id })),
    ...(n.votes
      ? {
          votes: {
            adopt: n.votes.adopt,
            revise: n.votes.revise,
            abstain: n.votes.abstain,
            unrecorded: n.votes.unrecorded,
          },
        }
      : {}),
  }));
  const record = body(normalized),
    sha256 = digest(JSON.stringify(record));
  return {
    sha256,
    text: JSON.stringify({ ...record, sha256 }, null, 2) + '\n',
    entries,
  };
}
function requireValid(test: unknown): asserts test {
  if (!test) throw Error('Invalid decision record.');
}
export function deriveRecord(events: Event[]) {
  const { config } = project(events);
  const entries: Node[] = [];
  let topic: string | undefined,
    latestProposal: string | undefined,
    currentTurn: string | undefined;
  let requests = new Map<Seat, string>(),
    objections: string[] = [],
    evidence: string[] = [],
    comparisons: string[] = [];
  const ballots = new Map<number, string>(),
    proposals = new Map<number, string>(),
    checks = new Map<number, string>();
  function add(kind: Kind, status: Status, links: Link[] = [], votes?: Counts) {
    const id = 'n' + (entries.length + 1);
    entries.push({
      id,
      kind,
      status,
      links: [
        ...optional('topic', kind === 'topic' ? undefined : topic),
        ...links,
      ],
      ...(votes ? { votes } : {}),
    });
    return id;
  }
  for (const event of events) {
    switch (event.type) {
      case 'topic': {
        topic = add('topic', 'opened');
        latestProposal = undefined;
        currentTurn = undefined;
        requests.clear();
        objections = [];
        evidence = [];
        comparisons = [];
        if (config.review) {
          const scope = add('evidence', 'scope-captured');
          evidence.push(scope);
          for (const f of config.review.findings) {
            const found = add('evidence', 'fallback-finding', [
              link('scope', scope),
            ]);
            evidence.push(found);
            if (f.observation)
              comparisons.push(
                add('check', 'comparison-recorded', [link('finding', found)]),
              );
          }
        }
        break;
      }
      case 'ballots': {
        requireValid(topic);
        const votes: Counts = {
          adopt: 0,
          revise: 0,
          abstain: 0,
          unrecorded: 3,
        };
        for (const b of event.ballots)
          if (
            b.intent === 'abstain' &&
            (b.vote === 'adopt' || b.vote === 'revise' || b.vote === 'abstain')
          ) {
            votes[b.vote]++;
            votes.unrecorded--;
          }
        const batch = add('ballot', 'recorded', [], votes);
        ballots.set(event.seq, batch);
        requests.clear();
        currentTurn = undefined;
        for (const b of event.ballots)
          if (b.intent === 'objection') {
            const id = add('objection', 'requested', [
              link('ballot', batch),
              ...optional('proposal', latestProposal),
              ...evidence.map((i) => link('topic-evidence', i)),
            ]);
            requests.set(b.seat, id);
            objections.push(id);
          }
        break;
      }
      case 'floor': {
        const request = requests.get(event.seat);
        currentTurn = request
          ? add('objection', 'floor-granted', [link('request', request)])
          : undefined;
        break;
      }
      case 'yield':
        if (event.proposal) {
          latestProposal = add('proposal', 'recorded', [
            ...optional('replaces', latestProposal),
            ...optional('same-turn', currentTurn),
          ]);
          proposals.set(event.seq, latestProposal);
        }
        currentTurn = undefined;
        break;
      case 'interrupted':
        currentTurn = undefined;
        break;
      case 'fixture':
        evidence.push(
          add(
            'evidence',
            event.allowed ? 'fixture-observed' : 'fixture-denied',
          ),
        );
        break;
      case 'check': {
        const proposal = proposals.get(event.proposalSeq);
        requireValid(proposal);
        checks.set(
          event.seq,
          add(
            'check',
            !event.allowed
              ? 'denied'
              : event.cases.every((x) => x.passed)
                ? 'passed'
                : 'failed',
            [link('proposal', proposal)],
          ),
        );
        break;
      }
      case 'idle': {
        const v = event.verdict;
        if (!v) break;
        const batch = ballots.get(v.ballotSeq);
        requireValid(batch);
        const p = v.proposal ? proposals.get(v.proposal.seq) : undefined,
          c = v.evidenceSeq !== null ? checks.get(v.evidenceSeq) : undefined;
        requireValid((!v.proposal || p) && (v.evidenceSeq === null || c));
        add('verdict', v.outcome, [
          link('ballot', batch),
          ...optional('proposal', p),
          ...optional('decision-check', c),
          ...objections.map((i) => link('topic-objection', i)),
          ...evidence.map((i) => link('topic-evidence', i)),
          ...comparisons.map((i) => link('topic-comparison', i)),
        ]);
        break;
      }
    }
  }
  // Validate our projection by the same finite vocabulary used by standalone readers.
  validateEntries(entries);
  return encode(entries);
}

const exact = (value: unknown, keys: string[]) =>
  typeof value === 'object' &&
  value !== null &&
  !Array.isArray(value) &&
  isDeepStrictEqual(Object.keys(value).sort(), [...keys].sort());
const target: Record<Relation, Kind> = {
  topic: 'topic',
  ballot: 'ballot',
  proposal: 'proposal',
  replaces: 'proposal',
  request: 'objection',
  'same-turn': 'objection',
  scope: 'evidence',
  finding: 'evidence',
  'decision-check': 'check',
  'topic-objection': 'objection',
  'topic-evidence': 'evidence',
  'topic-comparison': 'check',
};
function rules(n: Node): {
  required: Relation[];
  optional: Relation[];
  multiple: Relation[];
} {
  const required: Relation[] = n.kind === 'topic' ? [] : ['topic'];
  const opt: Relation[] = [],
    multiple: Relation[] = [];
  switch (n.kind) {
    case 'proposal':
      opt.push('replaces', 'same-turn');
      break;
    case 'objection':
      if (n.status === 'requested') {
        required.push('ballot');
        opt.push('proposal');
        multiple.push('topic-evidence');
      } else required.push('request');
      break;
    case 'evidence':
      if (n.status === 'fallback-finding') required.push('scope');
      break;
    case 'check':
      required.push(
        n.status === 'comparison-recorded' ? 'finding' : 'proposal',
      );
      break;
    case 'verdict':
      required.push('ballot');
      opt.push('proposal', 'decision-check');
      multiple.push('topic-objection', 'topic-evidence', 'topic-comparison');
      break;
  }
  return { required, optional: opt, multiple };
}
function validateEntries(nodes: Node[]) {
  requireValid(Array.isArray(nodes) && nodes.length <= 4096);
  const past = new Map<string, Node>();
  let topicEvidence: string[] = [],
    topicObjections: string[] = [],
    topicComparisons: string[] = [],
    decisionCheck: string | undefined;
  let topic: string | undefined,
    latestProposal: string | undefined,
    latestBallot: string | undefined,
    latestGrant: string | undefined,
    decidedBallot: string | undefined;
  for (const n of nodes) {
    requireValid(
      n &&
        exact(
          n,
          n.kind === 'ballot'
            ? ['id', 'kind', 'status', 'links', 'votes']
            : ['id', 'kind', 'status', 'links'],
        ) &&
        n.id === 'n' + (past.size + 1) &&
        typeof n.kind === 'string' &&
        Object.hasOwn(statuses, n.kind) &&
        (statuses[n.kind] as readonly string[]).includes(n.status) &&
        Array.isArray(n.links),
    );
    if (n.kind === 'topic') {
      topic = n.id;
      latestProposal = undefined;
      latestBallot = undefined;
      latestGrant = undefined;
      topicEvidence = [];
      topicObjections = [];
      topicComparisons = [];
      decisionCheck = undefined;
    }
    requireValid(topic);
    if (n.kind === 'ballot') {
      requireValid(
        exact(n.votes, ['adopt', 'revise', 'abstain', 'unrecorded']),
      );
      const counts = Object.values(n.votes!);
      requireValid(
        counts.every((x) => Number.isInteger(x) && x >= 0 && x <= 3) &&
          counts.reduce((a, b) => a + b, 0) === 3,
      );
    }
    const { required, optional, multiple } = rules(n);
    const seen = new Set<string>(),
      relations = new Set<Relation>();
    for (const l of n.links) {
      requireValid(
        exact(l, ['relation', 'id']) &&
          [...required, ...optional, ...multiple].includes(l.relation),
      );
      const p = past.get(l.id);
      requireValid(
        p &&
          p.kind === target[l.relation] &&
          (p.id === topic ||
            p.links.some((x) => x.relation === 'topic' && x.id === topic)),
      );
      requireValid(
        !seen.has(l.relation + '/' + l.id) &&
          (!relations.has(l.relation) || multiple.includes(l.relation)),
      );
      seen.add(l.relation + '/' + l.id);
      relations.add(l.relation);
      if (l.relation === 'request' || l.relation === 'topic-objection')
        requireValid(p.status === 'requested');
      if (l.relation === 'request')
        requireValid(
          p.links.some((x) => x.relation === 'ballot' && x.id === latestBallot),
        );
      if (l.relation === 'same-turn')
        requireValid(p.status === 'floor-granted' && p.id === latestGrant);
      if (l.relation === 'scope') requireValid(p.status === 'scope-captured');
      if (l.relation === 'finding')
        requireValid(p.status === 'fallback-finding');
      if (l.relation === 'topic-comparison')
        requireValid(p.status === 'comparison-recorded');
      if (l.relation === 'decision-check')
        requireValid(
          p.status !== 'comparison-recorded' &&
            p.links.some(
              (x) => x.relation === 'proposal' && x.id === latestProposal,
            ),
        );
      if (l.relation === 'replaces' || l.relation === 'proposal')
        requireValid(l.id === latestProposal);
      if (l.relation === 'ballot') requireValid(l.id === latestBallot);
    }
    requireValid(required.every((r) => relations.has(r)));
    if (n.kind === 'verdict' && n.status !== 'undecided') {
      const votes = past.get(latestBallot!)!.votes!;
      requireValid(
        relations.has('proposal') && votes[n.status as 'adopt' | 'revise'] >= 2,
      );
    }
    const ids = (role: Relation) =>
      n.links.filter((l) => l.relation === role).map((l) => l.id);
    if (n.kind === 'verdict' || n.status === 'requested')
      requireValid(
        isDeepStrictEqual(ids('topic-evidence'), topicEvidence) &&
          relations.has('proposal') === !!latestProposal,
      );
    if (n.kind === 'verdict') {
      requireValid(latestBallot && decidedBallot !== latestBallot);
      decidedBallot = latestBallot;
      requireValid(
        isDeepStrictEqual(ids('topic-objection'), topicObjections) &&
          isDeepStrictEqual(ids('topic-comparison'), topicComparisons) &&
          isDeepStrictEqual(
            ids('decision-check'),
            decisionCheck ? [decisionCheck] : [],
          ),
      );
    }
    if (n.kind === 'proposal')
      requireValid(relations.has('replaces') === !!latestProposal);
    if (n.kind === 'proposal' || n.kind === 'ballot') latestGrant = undefined;
    if (n.status === 'floor-granted') latestGrant = n.id;
    if (n.kind === 'evidence') topicEvidence.push(n.id);
    if (n.status === 'requested') topicObjections.push(n.id);
    if (n.status === 'comparison-recorded') topicComparisons.push(n.id);
    if (n.kind === 'check' && n.status !== 'comparison-recorded')
      decisionCheck = n.id;
    if (n.kind === 'proposal') decisionCheck = undefined;
    if (n.kind === 'ballot') latestBallot = n.id;
    if (n.kind === 'proposal') latestProposal = n.id;
    past.set(n.id, n);
  }
}
export function parseRecord(text: string) {
  try {
    const value = JSON.parse(text);
    requireValid(
      exact(value, ['format', 'version', 'entries', 'sha256']) &&
        value.format === format &&
        value.version === version &&
        typeof value.sha256 === 'string',
    );
    validateEntries(value.entries);
    const canonical = encode(value.entries);
    requireValid(canonical.sha256 === value.sha256 && canonical.text === text);
    return canonical;
  } catch {
    throw Error('Invalid decision record or checksum.');
  }
}
export function renderRecord(entries: Node[]) {
  const lines = ['Quorum decision record · offline replay'];
  let current = false,
    verdict = false;
  for (const n of entries) {
    if (n.kind === 'topic') {
      if (current && !verdict)
        lines.push('No verdict recorded for this topic.');
      current = true;
      verdict = false;
    }
    if (n.kind === 'verdict') verdict = true;
    const links = n.links.map((l) => l.relation + ' ' + l.id).join(', ');
    lines.push(
      n.id +
        '  ' +
        n.kind +
        ' · ' +
        n.status +
        (links ? '  [' + links + ']' : ''),
    );
    if (n.votes)
      lines.push(
        '    Votes  adopt ' +
          n.votes.adopt +
          ' · revise ' +
          n.votes.revise +
          ' · abstain ' +
          n.votes.abstain +
          ' · unrecorded ' +
          n.votes.unrecorded,
      );
  }
  if (!verdict)
    lines.push(
      current
        ? 'No verdict recorded for this topic.'
        : 'No topic or verdict recorded.',
    );
  return lines.join('\n');
}
