import {
  constants as fs,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  realpathSync,
  readlinkSync,
} from 'node:fs';
import {
  basename,
  extname,
  isAbsolute,
  join,
  relative,
  resolve,
} from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const maxSource = 65536,
  maxPatch = 98304;
const fail = (s: string): never => {
  throw Error(s);
};
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function scopedPath(s: string) {
  if (
    s.length > 220 ||
    !/^[a-zA-Z0-9_][a-zA-Z0-9._/-]*\.(?:[cm]?js|tsx?|jsx)$/.test(s) ||
    s.split('/').some((p) => !p || p.startsWith('.') || p === '..')
  )
    fail('Expected a literal repo-relative JS or TS source path.');
  return s;
}
export function within(root: string, path: string) {
  const rel = relative(root, path);
  return (
    rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel))
  );
}
export function readStableUtf8(path: string, limit: number) {
  if (realpathSync(path) !== path)
    fail('Symlinks are outside the review scope.');
  const fd = openSync(path, fs.O_RDONLY | fs.O_NOFOLLOW | fs.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit)
      fail('Expected a single regular file within the byte limit.');
    if (
      process.platform === 'linux' &&
      readlinkSync('/proc/self/fd/' + fd) !== path
    )
      fail('Opened path changed during review.');
    const named = lstatSync(path);
    if (
      realpathSync(path) !== path ||
      named.dev !== stat.dev ||
      named.ino !== stat.ino
    )
      fail('Source identity changed.');
    const bytes = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(fd, bytes, length, bytes.length - length, null);
      if (!n) break;
      length += n;
    }
    if (length !== stat.size || fstatSync(fd).mtimeMs !== stat.mtimeMs)
      fail('Source changed during capture.');
    return utf8.decode(bytes.subarray(0, length));
  } finally {
    closeSync(fd);
  }
}
function readText(path: string, limit: number) {
  const text = readStableUtf8(path, limit);
  if (
    /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(text) ||
    (text && !text.endsWith('\n'))
  )
    fail(
      'Review requires LF-terminated UTF-8 text without control characters.',
    );
  if (text.split('\n').some((line) => line.length > 2000))
    fail('Review line length limit exceeded.');
  return text;
}
type Hunk = {
  oldStart: number;
  newStart: number;
  oldCount: number;
  newCount: number;
  lines: string[];
};
interface Section {
  path: string;
  oldId: string;
  newId: string;
  hunks: Hunk[];
}
function parse(patch: string, scope: string[]): Section[] {
  const rows = patch.split('\n');
  rows.pop();
  const sections: Section[] = [];
  let i = 0;
  while (i < rows.length) {
    const path = scope.find((p) => rows[i] === 'diff --git a/' + p + ' b/' + p);
    if (!path || sections.some((s) => s.path === path))
      throw Error('Patch has an unselected, repeated, or unsupported path.');
    i++;
    const ids =
      /^index ([a-f0-9]{7,64})\.\.([a-f0-9]{7,64}) (100644|100755)$/.exec(
        rows[i++] ?? '',
      );
    if (!ids || rows[i++] !== '--- a/' + path || rows[i++] !== '+++ b/' + path)
      fail('Expected a regular same-path Git text modification with blob IDs.');
    const hunks: Hunk[] = [];
    while (i < rows.length && !rows[i].startsWith('diff --git ')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?: .*)?$/.exec(
        rows[i++],
      );
      if (!m) throw Error('Malformed or unsupported hunk header.');
      const [a, ac, b, bc] = [m[1], m[2] ?? '1', m[3], m[4] ?? '1'].map(Number);
      if ([a, ac, b, bc].some((n) => n > 65536) || (ac && !a) || (bc && !b))
        fail('Invalid hunk range.');
      const lines: string[] = [];
      while (i < rows.length && /^[ +\-]/.test(rows[i])) lines.push(rows[i++]);
      if (
        lines.filter((l) => l[0] !== '+').length !== ac ||
        lines.filter((l) => l[0] !== '-').length !== bc ||
        !lines.some((l) => l[0] !== ' ')
      )
        fail('Hunk counts do not match the patch body.');
      hunks.push({
        oldStart: a - (ac ? 1 : 0),
        newStart: b - (bc ? 1 : 0),
        oldCount: ac,
        newCount: bc,
        lines,
      });
    }
    if (!hunks.length) fail('No text hunks for ' + path);
    sections.push({ path, oldId: ids![1], newId: ids![2], hunks });
  }
  if (sections.length !== scope.length)
    fail('Each selected file must have exactly one patch section.');
  return sections;
}
export const blob = (text: string, algorithm = 'sha1') =>
  createHash(algorithm)
    .update('blob ' + Buffer.byteLength(text) + '\0')
    .update(text)
    .digest('hex');
export interface CapturedFile {
  path: string;
  before: string;
  after: string;
  oldId: string;
  newId: string;
  added: number;
  removed: number;
  lines: Set<number>;
  oldLines: Set<number>;
}
function reconstruct(section: Section, after: string): CapturedFile {
  const post = after ? after.slice(0, -1).split('\n') : [],
    pre: string[] = [];
  const lines = new Set<number>(),
    oldLines = new Set<number>();
  let pos = 0,
    added = 0,
    removed = 0;
  for (const h of section.hunks) {
    if (h.newStart < pos || h.newStart + h.newCount > post.length)
      fail('Hunk is outside the selected postimage.');
    pre.push(...post.slice(pos, h.newStart));
    pos = h.newStart;
    if (h.oldStart !== pre.length)
      fail('Overlapping or inconsistent base range.');
    for (const line of h.lines) {
      const content = line.slice(1);
      if (line[0] !== '-') {
        if (post[pos++] !== content)
          fail('Patch content does not match ' + section.path);
      }
      if (line[0] === '+') {
        lines.add(pos);
        added++;
      } else {
        pre.push(content);
        if (line[0] === '-') {
          oldLines.add(pre.length);
          removed++;
        }
      }
    }
  }
  pre.push(...post.slice(pos));
  const before = pre.length ? pre.join('\n') + '\n' : '';
  if (Buffer.byteLength(before) > maxSource)
    fail('Base image exceeds the file limit.');
  for (const algorithm of ['sha1', 'sha256']) {
    const oldId = blob(before, algorithm),
      newId = blob(after, algorithm);
    if (
      oldId.startsWith(section.oldId) &&
      newId.startsWith(section.newId) &&
      oldId !== newId
    )
      return {
        path: section.path,
        before,
        after,
        oldId,
        newId,
        added,
        removed,
        lines,
        oldLines,
      };
  }
  throw Error(
    'Git blob IDs do not match the reconstructed snapshots: ' + section.path,
  );
}
export function capture(
  repoArg: string,
  patchArg: string,
  scope: string[],
  rootArg?: string,
) {
  if (
    scope.length < 1 ||
    scope.length > 4 ||
    new Set(scope).size !== scope.length
  )
    fail('Select one to four distinct files.');
  scope.forEach(scopedPath);
  const repo = realpathSync(resolve(repoArg));
  const marker = lstatSync(join(repo, '.git'));
  if (!marker.isDirectory() && !marker.isFile())
    fail('Expected a Git repository root.');
  const root = realpathSync(resolve(rootArg ?? tmpdir()));
  if (
    !lstatSync(root).isDirectory() ||
    within(repo, root) ||
    root.split('/').includes('.git')
  )
    fail('Session output must be outside the reviewed repository.');
  const patch = resolve(patchArg);
  if (
    !['.patch', '.diff'].includes(extname(patch)) ||
    patch.split('/').includes('.git')
  )
    fail('Select a saved .diff or .patch file.');
  const raw = readText(patch, maxPatch);
  const sections = parse(raw, scope);
  const files = sections.map((s) => {
    const path = join(repo, s.path);
    return reconstruct(s, readText(path, maxSource));
  });
  return {
    root,
    repo: basename(repo),
    repoRoot: repo,
    patchHash: createHash('sha256').update(raw).digest('hex'),
    files,
  };
}
