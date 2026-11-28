import { isAbsolute } from 'node:path';
import type { Provider } from './provider.ts';
export interface ReviewFile {
  path: string;
  oldId: string;
  newId: string;
  added: number;
  removed: number;
  sample: string[];
}
export interface Finding {
  path: string;
  line: number;
  oldLine: number;
  name: string;
  before: string;
  after: string;
  fallback: number;
  observation?: { input: number; before: number; after: number };
}
export interface ReviewSnapshot {
  version: 1;
  repo: string;
  repoRoot: string;
  patchHash: string;
  check: boolean;
  files: ReviewFile[];
  findings: Finding[];
}
export function validSnapshot(r: ReviewSnapshot | undefined): boolean {
  if (
    !r ||
    r.version !== 1 ||
    typeof r.repoRoot !== 'string' ||
    !isAbsolute(r.repoRoot) ||
    typeof r.repo !== 'string' ||
    !/^[a-f0-9]{64}$/.test(r.patchHash) ||
    typeof r.check !== 'boolean' ||
    !Array.isArray(r.files) ||
    !r.files.length ||
    r.files.length > 4 ||
    !Array.isArray(r.findings) ||
    r.findings.length > 12
  )
    return false;
  const digest = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
  const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
  if (
    r.files.some(
      (f) =>
        !f ||
        typeof f.path !== 'string' ||
        !digest.test(f.oldId) ||
        !digest.test(f.newId) ||
        !count(f.added) ||
        !count(f.removed) ||
        !Array.isArray(f.sample) ||
        f.sample.length > 4 ||
        f.sample.some((x) => typeof x !== 'string'),
    )
  )
    return false;
  return r.findings.every(
    (f) =>
      f &&
      r.files.some((file) => file.path === f.path) &&
      count(f.line) &&
      f.line > 0 &&
      count(f.oldLine) &&
      f.oldLine > 0 &&
      [f.name, f.before, f.after].every((s) => typeof s === 'string') &&
      count(f.fallback) &&
      (r.check
        ? f.observation?.input === 0 &&
          f.observation.before === 0 &&
          f.observation.after === f.fallback
        : f.observation === undefined),
  );
}
export function sourceEvidence(r: ReviewSnapshot) {
  return r.files
    .flatMap((f) => [
      f.path +
        '  +' +
        f.added +
        ' −' +
        f.removed +
        '  ' +
        f.oldId.slice(0, 12) +
        ' → ' +
        f.newId.slice(0, 12),
      ...f.sample,
    ])
    .join('\n');
}
export function findingEvidence(f: Finding) {
  return (
    f.path +
    ':' +
    f.line +
    ' (' +
    f.name +
    ', base line ' +
    f.oldLine +
    ') changed ' +
    f.before +
    ' to ' +
    f.after +
    '.' +
    (f.observation
      ? ' Bundled zero check: before ' +
        f.observation.before +
        ', after ' +
        f.observation.after +
        '.'
      : ' If the input is zero, the new expression selects ' + f.fallback + '.')
  );
}
export function reviewCouncil(review: ReviewSnapshot): Provider {
  const found = review.findings.length > 0;
  return {
    async run(req, delta) {
      const speaker = ['Ada', 'Lin', 'Ren'][req.round];
      if (req.lane === 'ballot') {
        const active = req.seat === speaker;
        const intent = active
          ? req.seat === 'Lin' && found
            ? 'objection'
            : req.seat === 'Ren'
              ? 'address'
              : 'request'
          : 'abstain';
        const reason = active
          ? {
              Ada: 'Establish the selected diff and verified blob identities.',
              Lin: found
                ? 'A changed fallback handles zero differently.'
                : 'Report the coverage of the offline rule.',
              Ren: 'Distinguish observed behavior from intended behavior.',
            }[req.seat]
          : 'No further floor request.';
        const bid = {
          intent,
          reason,
          ...(intent === 'objection'
            ? { to: 'Ada' }
            : intent === 'address'
              ? { to: 'Lin' }
              : {}),
          ...(!speaker && found && req.seat !== 'Ren'
            ? { vote: 'revise' }
            : {}),
        };
        return { text: JSON.stringify(bid), read: null, written: null };
      }
      const speeches = {
        Ada:
          'The verified scope contains ' +
          review.files.length +
          ' modified file(s). Evidence is in session event #1.\n' +
          sourceEvidence(review) +
          '\n@handoff Lin',
        Lin: found
          ? review.findings.map(findingEvidence).join('\n') +
            '\n@proposal Confirm the changed zero behavior or restore the earlier fallback\n@handoff Ren'
          : 'The selected changes contain no matching direct-return fallback regression. Other correctness issues require human review.\n@handoff Ren',
        Ren: found
          ? (review.check
              ? 'The bundled check compared fixed operator semantics on zero.'
              : 'The evidence is a static comparison; no fixture check was selected.') +
            ' The application contract determines whether this change is intentional. No project code ran.'
          : 'No finding was established by this rule. The council abstains from approving the diff.',
      };
      const text = speeches[req.seat];
      for (const piece of text.match(/\S+\s*/g) ?? []) {
        delta(piece);
        if (process.stdout.isTTY) await new Promise((r) => setTimeout(r, 8));
      }
      return { text, read: null, written: null };
    },
  };
}
