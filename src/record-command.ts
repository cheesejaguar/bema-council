import {
  closeSync,
  fsyncSync,
  linkSync,
  lstatSync,
  openSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { readLog } from './journal.ts';
import { deriveRecord, renderRecord } from './decision-record.ts';
import { readStableUtf8, within } from './review-input.ts';
import { parseArgs } from 'node:util';

import {
  maxRecordBytes,
  readPortableRecord,
  verifyRecord,
} from './verify-record.ts';
const help = `bma record preview SESSION_DIR
bma record export SESSION_DIR --approve SHA256 --out NAME.quorum.json
bma record replay FILE
bma record verify FILE     Print a v1 JSON summary and return its exit code

Preview shows every export field on stdout. The checksum on stderr approves those exact
field values. Export creates one new private local file in an existing directory.
Replay reads only the specified record.`;
function snapshot(source: string) {
  try {
    if (!lstatSync(source).isDirectory()) throw Error();
    const dir = realpathSync(source);
    let bytes = 0,
      count = 0;
    const events = readLog(dir, (path) => {
      if (++count > 8192) throw Error();
      const text = readStableUtf8(path, 512 * 1024);
      bytes += Buffer.byteLength(text);
      if (bytes > 16 * 1024 * 1024) throw Error();
      return text;
    });
    const record = deriveRecord(events);
    if (Buffer.byteLength(record.text) > maxRecordBytes) throw Error();
    const header = events[0];
    return {
      record,
      dir,
      repo:
        header.type === 'session' ? header.config.review?.repoRoot : undefined,
    };
  } catch {
    throw Error(
      'Cannot preview this journal. Verify the format, integrity and size limits.',
    );
  }
}
function publishLocal(
  destination: string,
  text: string,
  dir: string,
  repo: string | undefined,
) {
  if (!destination.endsWith('.quorum.json'))
    throw Error('Choose a new file ending in .quorum.json.');
  let parent: string;
  try {
    parent = realpathSync(dirname(resolve(destination)));
  } catch {
    throw Error('Choose an existing local destination directory.');
  }
  if (within(dir, parent) || (repo && within(repo, parent)))
    throw Error(
      'Choose a destination outside the private journal and reviewed checkout.',
    );
  const target = join(parent, basename(destination)),
    stage = join(parent, '.quorum-export-' + randomUUID());
  let staged = false,
    linked = false;
  try {
    const fd = openSync(stage, 'wx', 0o600);
    staged = true;
    try {
      writeFileSync(fd, text);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    // Atomic exclusive publication of completed bytes, including against a competing exporter.
    linkSync(stage, target);
    linked = true;
    unlinkSync(stage);
    staged = false;
    const fdDir = openSync(parent, 'r');
    try {
      fsyncSync(fdDir);
    } finally {
      closeSync(fdDir);
    }
  } catch (e) {
    if (linked)
      throw Error('File created; directory durability could not be confirmed.');
    if ((e as NodeJS.ErrnoException).code === 'EEXIST')
      throw Error('Destination already exists. Choose a new file.');
    throw Error('Could not create a private file at the selected destination.');
  } finally {
    if (staged)
      try {
        unlinkSync(stage);
      } catch {}
  }
}
export function replayFile(file: string) {
  let record;
  try {
    record = readPortableRecord(file);
  } catch {
    throw Error('Invalid decision record, checksum or input file.');
  }
  console.log(renderRecord(record.entries));
  console.log('Verified SHA-256  ' + record.sha256);
}
export function recordCommand(argv: string[]) {
  if (argv[0] === 'verify') {
    const result = verifyRecord(argv.slice(1));
    console.log(JSON.stringify(result));
    process.exitCode = result.exitCode;
    return;
  }
  if (argv.length === 1 && ['--help', '-h'].includes(argv[0])) {
    console.log(help);
    return;
  }
  const [action, ...rest] = argv;
  let parsed;
  try {
    parsed = parseArgs({
      args: rest,
      tokens: true,
      allowPositionals: true,
      options: { approve: { type: 'string' }, out: { type: 'string' } },
    });
  } catch {
    throw Error(help);
  }
  const { positionals, values, tokens } = parsed;
  const opts = tokens.filter((t) => t.kind === 'option');
  if (
    positionals.length !== 1 ||
    !['preview', 'export', 'replay'].includes(action) ||
    (action === 'export'
      ? opts.length !== 2 ||
        !values.out ||
        !values.approve ||
        !/^[0-9a-f]{64}$/.test(values.approve)
      : opts.length !== 0)
  )
    throw Error(help);
  if (action === 'replay') {
    replayFile(positionals[0]);
    return;
  }
  const { record, dir, repo } = snapshot(positionals[0]);
  if (action === 'preview') {
    console.error(
      [
        'Local preview only. The complete file follows on stdout.',
        'Field                                    Export treatment',
        'Event identity and references            Remap to n1, n2, … within this record',
        'Topic, proposal and objection text        Omit text; retain milestones and links',
        'Ballot intents, votes and reasons         Retain objection milestones and vote counts; omit reasons and voters',
        'Verdict outcome and rationale             Retain outcome and links; omit rationale text',
        'Review scope, findings and examples       Retain evidence/check categories; omit paths, excerpts, hashes and values',
        'Prompts, speech, questions and handoffs   Omit raw content, names and addresses',
        'Model, session, account and local IDs     Omit',
        'Routing, cache, costs and reservations    Omit',
        'Unknown source fields                     Omit',
        'SHA-256                                   Compute over the redacted fields only',
      ].join('\n'),
    );
    process.stdout.write(record.text);
    console.error('Approval SHA-256  ' + record.sha256);
    return;
  }
  if (values.approve !== record.sha256)
    throw Error(
      'Preview checksum differs. Preview the current record before exporting.',
    );
  publishLocal(values.out!, record.text, dir, repo);
  console.log(
    'Exported private decision record. File SHA-256  ' +
      createHash('sha256').update(record.text).digest('hex'),
  );
}
