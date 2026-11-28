import { randomUUID } from 'node:crypto';
import type { Event, Journal } from './journal.ts';
export type Caps = {
  runMicroUsd: number;
  dispatchMicroUsd: number;
  tariff: 'fixture-v1';
};
export type Charge =
  | {
      type: 'spend-reserved';
      id: string;
      model: string;
      lane: string;
      maximum: number;
    }
  | { type: 'spend-settled'; id: string; reported: number | null };
type Hold = { maximum: number; reported: number | null; settled: boolean };
const natural = (x: unknown): x is number =>
  Number.isSafeInteger(x) && Number(x) >= 0;
export function validCaps(c: Caps | undefined): c is Caps {
  return (
    !!c &&
    c.tariff === 'fixture-v1' &&
    natural(c.runMicroUsd) &&
    natural(c.dispatchMicroUsd) &&
    c.dispatchMicroUsd > 0 &&
    c.runMicroUsd >= c.dispatchMicroUsd &&
    c.runMicroUsd <= 1000000
  );
}
export class Account {
  caps: Caps;
  holds = new Map<string, Hold>();
  exposure = 0;
  breached = false;
  constructor(caps: Caps) {
    if (!validCaps(caps)) throw Error('Invalid spend caps.');
    this.caps = caps;
  }
  apply(e: Charge) {
    if (e.type === 'spend-reserved') {
      if (
        this.breached ||
        !natural(e.maximum) ||
        !e.maximum ||
        e.maximum > this.caps.dispatchMicroUsd ||
        this.exposure + e.maximum > this.caps.runMicroUsd
      )
        throw Error('Spend cap refused dispatch.');
      if (
        !/^[a-f0-9-]{36}$/.test(e.id) ||
        this.holds.has(e.id) ||
        !e.model ||
        !e.lane
      )
        throw Error('Invalid spend reservation.');
      this.exposure += e.maximum;
      this.holds.set(e.id, {
        maximum: e.maximum,
        reported: null,
        settled: false,
      });
      return;
    }
    const hold = this.holds.get(e.id);
    if (!hold || !(e.reported === null || natural(e.reported)))
      throw Error('Invalid spend settlement.');
    if (hold.settled) {
      if (hold.reported !== e.reported)
        throw Error('Conflicting spend settlement.');
      return;
    }
    hold.settled = true;
    hold.reported = e.reported;
    if (e.reported !== null) {
      this.exposure += e.reported - hold.maximum;
      if (e.reported > hold.maximum) this.breached = true;
    }
  }
  summary() {
    const values = [...this.holds.values()];
    return {
      unit: 'simulated USD millionths',
      caps: this.caps,
      exposure: this.exposure,
      reported: values.reduce((a, h) => a + (h.reported ?? 0), 0),
      uncertainHeld: values
        .filter((h) => h.reported === null)
        .reduce((a, h) => a + h.maximum, 0),
      pending: values.filter((h) => !h.settled).length,
      unknown: values.filter((h) => h.settled && h.reported === null).length,
      dispatches: values.length,
      breached: this.breached,
      actualProviderCalls: 0,
      actualProviderSpendUsd: 0,
    };
  }
}
export function restoreAccount(events: Event[]) {
  const first = events[0];
  if (
    first?.type !== 'session' ||
    first.config.mode !== 'provider-check' ||
    !validCaps(first.config.spend)
  )
    throw Error('No qualified spend policy for this session.');
  const account = new Account(first.config.spend);
  for (const e of events)
    if (e.type === 'spend-reserved' || e.type === 'spend-settled')
      account.apply(e);
  return account;
}
export function reserve(
  j: Journal,
  model: string,
  lane: string,
  maximum: number,
) {
  const e = {
    type: 'spend-reserved' as const,
    id: randomUUID(),
    model,
    lane,
    maximum,
  };
  restoreAccount(j.events).apply(e);
  j.append(e);
  return e.id;
}
export function settle(j: Journal, id: string, reported: number | null) {
  const account = restoreAccount(j.events);
  const already = account.holds.get(id)?.settled;
  const e = { type: 'spend-settled' as const, id, reported };
  account.apply(e);
  if (!already) j.append(e);
  if (account.breached)
    throw Error(
      'Reported charge exceeded reserved bound. Further dispatch blocked.',
    );
}
export const routes: Record<string, string> = Object.freeze({
  'openai/gpt-4.1-mini': 'openai',
  'anthropic/claude-sonnet-4.5': 'anthropic',
  'google/gemini-2.5-flash': 'google-ai-studio',
});
export function routing(model: string) {
  if (!Object.hasOwn(routes, model))
    throw Error('No qualified tariff for this route.');
  return {
    only: [routes[model]],
    allow_fallbacks: false,
    require_parameters: true,
    max_price: { prompt: 1, completion: 2, request: 0 },
  };
}
export function dispatchLease(
  j: Journal,
  send: typeof fetch,
  model: string,
  lane: string,
  maxOutput: number,
  signal?: AbortSignal,
) {
  let attempted = false,
    id: string | undefined,
    closed = false;
  const decision = lane === 'decision';
  return {
    fetch: async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (closed || attempted)
        throw Error('Retry requires a separate reservation.');
      attempted = true;
      const req = new Request(input, init);
      const body = await req.clone().text(),
        wire = JSON.parse(body);
      const u = new URL(req.url);
      if (
        req.method !== 'POST' ||
        u.origin !== 'https://openrouter.ai' ||
        (u.search !== '' &&
          !(u.pathname === '/api/v1/messages' && u.search === '?beta=true')) ||
        u.hash ||
        wire.model !== model
      )
        throw Error('Unqualified request.');
      if (decision) {
        if (
          model !== 'typesafe/jev-1.13' ||
          u.pathname !== '/api/alpha/decisions'
        )
          throw Error('Unknown decision route.');
      } else {
        const endpoint = model.startsWith('anthropic/')
          ? '/api/v1/messages'
          : '/api/v1/chat/completions';
        if (
          u.pathname !== endpoint ||
          req.headers.get('x-session-id') !== lane ||
          wire.stream !== true ||
          JSON.stringify(wire.provider) !== JSON.stringify(routing(model)) ||
          (wire.max_tokens !== undefined &&
            wire.max_completion_tokens !== undefined) ||
          (wire.max_tokens ?? wire.max_completion_tokens) !== maxOutput ||
          wire.models ||
          wire.tools ||
          wire.plugins
        )
          throw Error('Unbounded or mismatched provider request.');
      }
      if (
        !natural(maxOutput) ||
        maxOutput < 1 ||
        maxOutput > 384 ||
        Buffer.byteLength(body) > 128000
      )
        throw Error('Unbounded dispatch.');
      signal?.throwIfAborted();
      req.signal.throwIfAborted();
      if (closed) throw Error('Dispatch already closed.');
      // The fixture tariff is defined over actual serialized bytes, bounded output and fixed framing.
      id = reserve(
        j,
        model,
        lane,
        decision ? 800 : 256 + Buffer.byteLength(body) + 2 * maxOutput,
      );
      return send(
        new Request(req, {
          redirect: 'error',
          signal: signal ? AbortSignal.any([signal, req.signal]) : req.signal,
        }),
      );
    },
    finish(reported: number | null) {
      closed = true;
      if (id) settle(j, id, reported);
    },
  };
}
