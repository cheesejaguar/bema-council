import { basename, dirname, join, resolve } from 'node:path';
import { lstatSync, realpathSync } from 'node:fs';
import { parseRecord } from './decision-record.ts';
import { readStableUtf8 } from './review-input.ts';

export const maxRecordBytes = 4 * 1024 * 1024;
const contract = { format: 'quorum-verification', version: 1 } as const;
type Fault = 'rejected' | 'unreadable';
class InputFailure extends Error {
  status: Fault;
  constructor(status: Fault) {
    super(status);
    this.status = status;
  }
}
export function readPortableRecord(file: string) {
  let text: string;
  try {
    const selected = resolve(file);
    // Resolve the directory only. A swapped final symlink must not change the selected file.
    const path = join(realpathSync(dirname(selected)), basename(selected));
    const info = lstatSync(path);
    if (!info.isFile() || info.nlink !== 1 || info.size > maxRecordBytes)
      throw new InputFailure('rejected');
    text = readStableUtf8(path, maxRecordBytes);
  } catch (error) {
    if (error instanceof InputFailure) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    throw new InputFailure(
      code && code !== 'ELOOP' && code !== 'ERR_ENCODING_INVALID_ENCODED_DATA'
        ? 'unreadable'
        : 'rejected',
    );
  }
  try {
    return parseRecord(text);
  } catch {
    throw new InputFailure('rejected');
  }
}
const codes = { verified: 0, rejected: 1, usage: 2, unreadable: 3 } as const;
export function verifyRecord(args: readonly string[], cwd = process.cwd()) {
  const paths = args[0] === '--' ? args.slice(1) : args;
  const file = paths[0];
  if (
    paths.length !== 1 ||
    !file ||
    file.includes('\0') ||
    /^[a-z][a-z0-9+.-]*:\/\//i.test(file) ||
    (args[0] !== '--' && file.startsWith('-'))
  ) {
    return { ...contract, status: 'usage', exitCode: codes.usage } as const;
  }
  try {
    const record = readPortableRecord(resolve(cwd, file));
    const verdicts = { adopt: 0, revise: 0, undecided: 0 };
    for (const entry of record.entries) {
      if (
        entry.kind === 'verdict' &&
        (entry.status === 'adopt' ||
          entry.status === 'revise' ||
          entry.status === 'undecided')
      )
        verdicts[entry.status]++;
    }
    return {
      ...contract,
      status: 'verified',
      exitCode: codes.verified,
      recordVersion: 1,
      recordSha256: record.sha256,
      entries: record.entries.length,
      verdicts,
    } as const;
  } catch (error) {
    if (!(error instanceof InputFailure)) throw error;
    return {
      ...contract,
      status: error.status,
      exitCode: codes[error.status],
    } as const;
  }
}
