'use strict';
// Only bounded numeric operands enter this worker. There is no source-code input.
const fallbacks = process.argv.slice(2).map(Number);
if (
  !process.permission ||
  process.permission.has('fs.write') ||
  process.permission.has('child') ||
  fallbacks.length > 12 ||
  fallbacks.some((n) => !Number.isSafeInteger(n) || n < 1 || n > 999999999)
)
  process.exit(2);
const compare = (value, fallback) => ({
  input: value,
  before: value ?? fallback,
  after: value || fallback,
});
process.stdout.write(JSON.stringify(fallbacks.map((n) => compare(0, n))));
