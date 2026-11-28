// Called by the trusted installer. All package-tree links are inspected as links.
import { createHash } from 'node:crypto';
import {
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const receipt = '.quorum-install-v1.json';
const reject = () => {
  throw Error(
    'Package ownership or contents differ. Existing files preserved.',
  );
};
export function supportsRuntime(version) {
  const [major, minor] = version.split('.').map(Number);
  return major > 22 || (major === 22 && minor >= 19);
}
function owned(path, type) {
  const stat = lstatSync(path);
  if (
    stat.uid !== process.geteuid() ||
    (stat.mode & 0o022) !== 0 ||
    (type === 'dir' ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1)
  )
    reject();
  return stat;
}
function inventory(root, expected, top = true) {
  const names = readdirSync(root)
    .sort()
    .filter((name) => !top || name !== receipt);
  if (
    expected &&
    (!Array.isArray(expected) ||
      expected.length !== names.length ||
      names.some((name, i) => expected[i]?.[0] !== name))
  )
    reject();
  return names.map((name, i) => {
    const path = join(root, name);
    const stat = lstatSync(path);
    if (stat.uid !== process.geteuid()) reject();
    const mode = stat.mode & 0o777;
    const kind = stat.isDirectory()
      ? 'd'
      : stat.isFile()
        ? 'f'
        : stat.isSymbolicLink()
          ? 'l'
          : '';
    if (
      !kind ||
      (kind === 'f' && stat.nlink !== 1) ||
      (kind !== 'l' && mode & 0o022)
    )
      reject();
    const prior = expected?.[i];
    if (
      prior &&
      (!Array.isArray(prior) ||
        prior.length !== 4 ||
        prior[1] !== kind ||
        prior[2] !== mode ||
        (kind === 'd' && !Array.isArray(prior[3])))
    )
      reject();
    const data =
      kind === 'd'
        ? inventory(path, prior?.[3], false)
        : kind === 'l'
          ? readlinkSync(path)
          : createHash('sha256').update(readFileSync(path)).digest('hex');
    if (prior && kind !== 'd' && data !== prior[3]) reject();
    return [name, kind, mode, data];
  });
}
function manifest(root) {
  owned(root, 'dir');
  const file = join(root, receipt);
  if (owned(file, 'file').size > 8 * 1024 * 1024) reject();
  const data = JSON.parse(readFileSync(file, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.entries)) reject();
  return data.entries;
}
function main([action, path, other]) {
  switch (action) {
    case 'runtime':
      if (!supportsRuntime(process.versions.node))
        throw Error('Quorum requires Node 22.19 or newer.');
      return;
    case 'dir':
    case 'file':
      owned(path, action);
      return;
    case 'seal':
      owned(path, 'dir');
      writeFileSync(
        join(path, receipt),
        JSON.stringify({ version: 1, entries: inventory(path) }) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
      return;
    case 'verify':
      inventory(path, manifest(path));
      return;
    case 'compare':
      owned(other, 'dir');
      inventory(other, manifest(path));
      return;
    default:
      throw Error('Unknown installer check.');
  }
}
if (
  process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url
) {
  try {
    main(process.argv.slice(2));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
