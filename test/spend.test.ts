import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { Journal, project, readLog } from '../src/journal.ts';
import { defaults, prefixes } from '../src/council.ts';
import type { Config } from '../src/council.ts';
import {
  Account,
  dispatchLease,
  reserve,
  restoreAccount,
  routing,
  settle,
} from '../src/spend.ts';
import { router } from '../src/router.ts';
import { fixtureFetch } from '../src/provider-fixture.ts';
import { WireUsage } from '../src/wire-usage.ts';
import type { Request as CouncilRequest } from '../src/provider.ts';
const id = 'openai/gpt-4.1-mini',
  cap = {
    runMicroUsd: 50000,
    dispatchMicroUsd: 10000,
    tariff: 'fixture-v1' as const,
  };
function context(t: { after: (f: () => void) => void }, caps = cap) {
  const dir = mkdtempSync(join(tmpdir(), 'quorum-spend-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const j = new Journal(dir);
  t.after(() => {
    try {
      j.close();
    } catch {}
  });
  const config: Config = {
    mode: 'provider-check',
    id: randomUUID(),
    models: defaults,
    turns: 2,
    calls: 16,
    policy: 'local',
    prefixes: prefixes(),
    fixture: false,
    spend: caps,
  };
  j.append({ type: 'session', config });
  const req: CouncilRequest = {
    config,
    seat: 'Lin',
    lane: 'ballot',
    round: 0,
    cue: 'BALLOT: synthetic zero case',
    history: [],
  };
  return { j, config, req, dir };
}
test('pending funds survive hard exit and reopen, duplicate settlements are idempotent, and over-bounds stop dispatch', (t) => {
  const { j, dir } = context(t, {
    ...cap,
    runMicroUsd: 100,
    dispatchMicroUsd: 100,
  });
  j.close();
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import {Journal} from './src/journal.ts';import {reserve} from './src/spend.ts';const j=new Journal(process.argv[1]);reserve(j,'openai/gpt-4.1-mini','example',100);process.kill(process.pid,'SIGKILL');`,
      dir,
    ],
    { env: {}, timeout: 5000 },
  );
  assert.equal(child.signal, 'SIGKILL');
  assert.equal(Number(readFileSync(join(dir, '.writer'), 'utf8')), child.pid);
  assert.throws(() => new Journal(dir), /EEXIST/);
  unlinkSync(join(dir, '.writer')); // Test owns the dead child's temporary session.
  const next = new Journal(dir);
  try {
    const entry = next.events.find((e) => e.type === 'spend-reserved')!;
    assert.equal(restoreAccount(next.events).summary().pending, 1);
    assert.throws(() => reserve(next, id, 'retry', 1), /cap refused/);
    settle(next, entry.id, 20);
    const n = next.events.length;
    settle(next, entry.id, 20);
    assert.equal(next.events.length, n);
    assert.throws(() => settle(next, entry.id, 0), /Conflicting/);
    const two = reserve(next, id, 'new attempt', 80);
    assert.throws(() => settle(next, two, 81), /exceeded/);
    assert.equal(restoreAccount(readLog(dir)).summary().exposure, 101);
    assert.throws(() => reserve(next, id, 'third', 1), /cap refused/);
    project(readLog(dir));
  } finally {
    next.close();
  }
});
test('physical send requires its durable reservation; hidden retry, wrong route and per-dispatch overrun never reach transport', async (t) => {
  const { j, dir } = context(t);
  let calls = 0;
  const send: typeof fetch = async () => {
    calls++;
    assert.equal(restoreAccount(readLog(dir)).summary().pending, 1);
    return new Response('ok');
  };
  const body = {
    model: id,
    max_tokens: 96,
    stream: true,
    provider: routing(id),
  };
  const make = (
    url = 'https://openrouter.ai/api/v1/chat/completions',
    b = body,
  ) =>
    new Request(url, {
      method: 'POST',
      headers: { 'x-session-id': 'lane' },
      body: JSON.stringify(b),
    });
  const lease = dispatchLease(j, send, id, 'lane', 96);
  await lease.fetch(make());
  await assert.rejects(lease.fetch(make()), /Retry/);
  lease.finish(null);
  const amount = restoreAccount(j.events).summary().uncertainHeld;
  assert.ok(amount > 0);
  for (const req of [
    make('https://example.invalid/'),
    make(undefined, { ...body, max_tokens: 999 }),
    make(undefined, {
      ...body,
      provider: { ...body.provider, allow_fallbacks: true },
    }),
  ]) {
    const other = dispatchLease(j, send, id, 'lane', 96);
    await assert.rejects(other.fetch(req));
  }
  const tight = context(t, { ...cap, dispatchMicroUsd: 1 });
  await assert.rejects(router(tight.j, send).run(tight.req, () => {}));
  assert.equal(restoreAccount(tight.j.events).summary().dispatches, 0);
  assert.equal(calls, 1);
  const a = new Account({ ...cap, runMicroUsd: 5, dispatchMicroUsd: 5 });
  const e = {
    type: 'spend-reserved' as const,
    id: randomUUID(),
    maximum: 5,
    model: id,
    lane: 'lane',
  };
  a.apply(e);
  assert.throws(() => a.apply({ ...e, id: randomUUID() }), /cap/);
});
test('complete receipts refund only valid billed amounts; partial, absent, malformed and zero observations remain distinct', async (t) => {
  for (const kind of [
    'valid',
    'missing',
    'malformed',
    'missing-tokens',
    'byok',
    'zero',
    'bad-cache',
    'no-cache',
    'early-eof',
    'server-error',
  ] as const) {
    const { j, req } = context(t);
    let attempts = 0;
    const send: typeof fetch = async (input, init) => {
      attempts++;
      if (kind === 'server-error')
        return new Response('{}', {
          status: 503,
          headers: { 'retry-after': '0' },
        });
      const r = await fixtureFetch(input, init);
      let s = await r.text();
      if (kind === 'early-eof') s = s.replace('data: [DONE]\n\n', '');
      s = s
        .split('\n\n')
        .map((line) => {
          if (!line.startsWith('data: {')) return line;
          const e = JSON.parse(line.slice(6)),
            u = e.usage;
          if (u) {
            if (kind === 'missing') delete e.usage;
            if (kind === 'malformed') u.cost = '0';
            if (kind === 'missing-tokens') delete u.completion_tokens;
            if (kind === 'byok') u.is_byok = true;
            if (kind === 'zero') {
              u.cost = 0;
              u.prompt_tokens_details.cached_tokens = 0;
            }
            if (kind === 'bad-cache')
              u.prompt_tokens_details.cached_tokens = -7;
            if (kind === 'no-cache') delete u.prompt_tokens_details;
          }
          return 'data: ' + JSON.stringify(e);
        })
        .join('\n\n');
      return new Response(s, { headers: r.headers });
    };
    const operation = router(j, send).run(req, () => {});
    if (['early-eof', 'server-error'].includes(kind))
      await assert.rejects(operation);
    else {
      const result = await operation;
      assert.equal(
        result.read,
        ['missing', 'bad-cache', 'no-cache'].includes(kind)
          ? null
          : kind === 'zero'
            ? 0
            : 7,
        kind,
      );
    }
    const money = restoreAccount(j.events).summary();
    assert.equal(attempts, 1, kind);
    assert.equal(money.pending, 0);
    if (kind === 'valid' || kind === 'zero' || kind === 'no-cache') {
      assert.equal(money.unknown, 0, kind);
      assert.equal(money.reported, kind === 'zero' ? 0 : 120);
    } else {
      assert.equal(money.unknown, 1, kind);
      assert.ok(money.uncertainHeld >= 120);
    }
  }
});
test('cancel before dispatch sends nothing; cancel after admission keeps the full bound and late completion cannot credit it', async (t) => {
  const { j, req } = context(t);
  let sent = 0;
  const early = new AbortController();
  early.abort();
  await assert.rejects(
    router(j, async () => {
      sent++;
      return new Response();
    }).run({ ...req, signal: early.signal }, () => {}),
  );
  assert.equal(sent, 0);
  const abort = new AbortController();
  let enter!: () => void, release!: () => void;
  const started = new Promise<void>((r) => (enter = r)),
    hold = new Promise<void>((r) => (release = r));
  const late = router(j, async (input, init) => {
    sent++;
    enter();
    await hold;
    return fixtureFetch(input, init);
  }).run({ ...req, signal: abort.signal }, () => {
    throw Error('late stream delta');
  });
  await started;
  abort.abort();
  assert.equal(restoreAccount(j.events).summary().unknown, 1);
  release();
  await assert.rejects(late);
  assert.equal(restoreAccount(j.events).summary().reported, 0);
  assert.equal(sent, 1);
});
test('cache observation and spend are independent; conflicting or partial messages retain the ceiling', () => {
  const wire = new WireUsage();
  wire.observe({
    type: 'message_start',
    message: {
      usage: { input_tokens: 88, output_tokens: 0, cache_read_input_tokens: 0 },
    },
  });
  assert.equal(wire.read, 0);
  assert.equal(wire.written, null);
  assert.equal(wire.reported(), null);
  wire.observe({
    type: 'message_delta',
    delta: { stop_reason: 'end_turn' },
    usage: { output_tokens: 12, cost: 0.00012, is_byok: false },
  });
  assert.equal(wire.reported(), null);
  wire.observe({ type: 'message_stop' });
  assert.equal(wire.reported(), 120);
  wire.observe({ usage: { cost: 0.00008, is_byok: false } });
  assert.equal(wire.reported(), null);
});
