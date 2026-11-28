// Test preloader, confined to one disposable session root. Inject exactly one I/O error.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';

const {
  QUORUM_TEST_ROOT: root,
  QUORUM_TEST_SELECTOR: selector,
  QUORUM_TEST_BOUNDARY: boundary,
  QUORUM_TEST_ERRNO: code,
  QUORUM_TEST_AUDIT: audit,
  QUORUM_CAPTURE: capture,
} = process.env;
const open = fs.openSync,
  write = fs.writeFileSync,
  sync = fs.fsyncSync,
  rename = fs.renameSync,
  close = fs.closeSync;
const opened = new Map(),
  lanes = new Map();
let selected,
  fired = false;

function fail() {
  fired = true;
  const calls = fs.existsSync(capture)
    ? fs.readFileSync(capture, 'utf8').trim().split('\n').filter(Boolean).length
    : 0;
  const hash = createHash('sha256');
  for (const name of fs
    .readdirSync(selected.dir)
    .sort()
    .filter((n) => /^\d{6}\.json$/.test(n)))
    hash.update(fs.readFileSync(path.join(selected.dir, name)));
  write(
    audit,
    JSON.stringify({
      event: selected.event,
      sendsAtFault: calls,
      numberedSha256: hash.digest('hex'),
      boundary,
      code,
    }),
    { flag: 'wx' },
  );
  throw Object.assign(new Error('injected journal ' + code), { code });
}
fs.openSync = function (file, ...args) {
  const fd = open(file, ...args);
  if (typeof file === 'string' && file.startsWith(root + path.sep))
    opened.set(fd, file);
  return fd;
};
fs.closeSync = function (fd) {
  opened.delete(fd);
  return close(fd);
};
fs.writeFileSync = function (fd, data, ...args) {
  const file = opened.get(fd);
  if (
    !fired &&
    !selected &&
    file &&
    path.basename(file).startsWith('.event-') &&
    typeof data === 'string'
  ) {
    const event = JSON.parse(data);
    if (event.type === 'spend-reserved') lanes.set(event.id, event.lane);
    const [kind, lane] = selector.split('/');
    if (
      event.type === kind &&
      (!lane ||
        event.kind === lane ||
        (event.lane ?? lanes.get(event.id))?.endsWith('-' + lane))
    ) {
      selected = { event, fd, file, dir: path.dirname(file), published: false };
      if (boundary === 'partial-write') {
        write(fd, data.slice(0, 17), ...args);
        fail();
      }
    }
  }
  return write(fd, data, ...args);
};
fs.fsyncSync = function (fd) {
  if (
    !fired &&
    selected &&
    ((boundary === 'file-sync' && opened.get(fd) === selected.file) ||
      (boundary === 'directory-sync' &&
        selected.published &&
        opened.get(fd) === selected.dir))
  )
    fail();
  return sync(fd);
};
fs.renameSync = function (from, to) {
  if (!fired && selected?.file === from && boundary === 'rename') fail();
  const result = rename(from, to);
  if (selected?.file === from) selected.published = true;
  return result;
};
syncBuiltinESMExports();
