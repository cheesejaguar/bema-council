// Preloaded exclusively into disposable test subprocesses, never shipped in the runtime.
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { basename, dirname } from 'node:path';
const [file, boundary] = [
  process.env.QUORUM_TEST_DECISION,
  process.env.QUORUM_TEST_BOUNDARY,
];
const dir = dirname(file);
const originalOpen = fs.openSync,
  originalSync = fs.fsyncSync,
  originalRename = fs.renameSync;
let tempFd,
  published = false;
function interrupt(point) {
  if (point === boundary) process.kill(process.pid, 'SIGKILL');
}
fs.openSync = function (path, ...args) {
  const fd = originalOpen(path, ...args);
  if (
    typeof path === 'string' &&
    dirname(path) === dir &&
    basename(path).startsWith('.event-')
  )
    tempFd = fd;
  return fd;
};
fs.fsyncSync = function (fd) {
  if (fd === tempFd && !published) interrupt('before-file-sync');
  const result = originalSync(fd);
  if (fd === tempFd && !published) interrupt('after-file-sync');
  if (published) interrupt('after-directory-sync');
  return result;
};
fs.renameSync = function (from, to) {
  if (to === file) interrupt('before-rename');
  const result = originalRename(from, to);
  if (to === file) {
    published = true;
    interrupt('after-rename');
  }
  return result;
};
syncBuiltinESMExports();
