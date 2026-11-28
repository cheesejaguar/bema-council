// Pure offline token-count worksheet. Accept only an explicitly staged js-tiktoken 1.0.21 package.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { resolve, join } from 'node:path';
const root = resolve(process.argv[2]),
  manifest = join(root, 'package.json');
const meta = JSON.parse(readFileSync(manifest, 'utf8'));
assert.equal(meta.name, 'js-tiktoken');
assert.equal(meta.version, '1.0.21');
const { encodingForModel, getEncodingNameForModel } =
  createRequire(manifest)(root);
const model = 'gpt-4.1-mini';
const enc = encodingForModel(model);
const prefix = [
  'Synthetic worksheet. Keep explicit zero values. For a missing value, use the stated default.',
  ...Array.from(
    { length: 90 },
    (_, i) =>
      'Case ' +
      String(i + 1).padStart(2, '0') +
      ': an explicit zero stays zero; a missing value defaults to three.',
  ),
].join('\n');
const tails = [
  'What is the result for zero?',
  'What is the result for missing?',
];
const prefixTokens = enc.encode(prefix).length,
  tailTokens = tails.map((t) => enc.encode(t).length);
assert.ok(prefixTokens >= 1500);
assert.ok(tails[0] !== tails[1]);
const framingHeadroom = 2048 - prefixTokens - Math.max(...tailTokens);
assert.ok(framingHeadroom > 0);
const boundedMicroUsd = Math.ceil((2048 * 70) / 100 + 64 * 2);
assert.ok(2 * boundedMicroUsd <= 3200);
console.log(
  JSON.stringify(
    {
      status: 'offline-plan-only',
      model,
      encoding: getEncodingNameForModel(model),
      tokenizer: meta.name + '@' + meta.version,
      prefixSha256: createHash('sha256').update(prefix).digest('hex'),
      prefixTokens,
      tailTokens,
      framingHeadroom,
      maxInputIncludingFraming: 2048,
      maxOutput: 64,
      conditionalMicroUsdPerRequest: boundedMicroUsd,
      conditionalMicroUsdTotal: 2 * boundedMicroUsd,
      providerCalls: 0,
    },
    null,
    2,
  ),
);
