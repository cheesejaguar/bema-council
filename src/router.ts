import { createModels } from '@earendil-works/pi-ai';
import { openrouterProvider } from '@earendil-works/pi-ai/providers/openrouter';
import { limits, seats } from './council.ts';
import type { Provider } from './provider.ts';
import { dispatchLease, routing } from './spend.ts';
import { WireUsage } from './wire-usage.ts';
import type { Journal } from './journal.ts';

const models = createModels();
models.setProvider(openrouterProvider());
export const catalog = () =>
  models
    .getModels('openrouter')
    .map((m) => m.id)
    .sort();
export function ensureModels(ids: string[]) {
  for (const id of ids) {
    if (!models.getModel('openrouter', id))
      throw Error('Unknown Pi OpenRouter chat model: ' + id);
    routing(id);
  }
}
export function router(j: Journal, send: typeof fetch): Provider {
  return {
    async run(req, delta) {
      const id = req.config.models[seats.indexOf(req.seat)],
        model = models.getModel('openrouter', id);
      if (!model) throw Error('Unknown OpenRouter model.');
      const lane = req.config.id + '-' + req.seat + '-' + req.lane,
        maxTokens =
          req.lane === 'speech' ? limits.speechTokens : limits.ballotTokens;
      const signal = req.signal ?? AbortSignal.timeout(60000),
        lease = dispatchLease(j, send, id, lane, maxTokens, signal),
        usage = new WireUsage();
      let text = '',
        done = false,
        wireDone = false,
        charge: number | null = null;
      const guardedFetch: typeof fetch = async (input, init) => {
        const res = await lease.fetch(input, init);
        if (!res.ok || !res.body || id.startsWith('anthropic/')) return res;
        // The chat SDK may synthesize a stop at EOF. Require the OpenRouter SSE terminator as well.
        let tail = '';
        const decoder = new TextDecoder();
        const body = res.body.pipeThrough(
          new TransformStream<Uint8Array, Uint8Array>({
            transform(bytes, controller) {
              const sample = tail + decoder.decode(bytes, { stream: true });
              if (/(?:^|\n)data: ?\[DONE\]\r?\n\r?\n/.test(sample))
                wireDone = true;
              tail = sample.slice(-32);
              controller.enqueue(bytes);
            },
          }),
        );
        return new Response(body, {
          status: res.status,
          statusText: res.statusText,
          headers: res.headers,
        });
      };
      const cancel = () => lease.finish(null);
      signal.addEventListener('abort', cancel, { once: true });
      try {
        signal.throwIfAborted();
        const stream = models.stream(
          model,
          {
            systemPrompt: req.config.prefixes[req.seat],
            messages: [
              ...req.history.map((h) => ({
                role: 'user' as const,
                content: h.text,
                timestamp: h.seq,
              })),
              { role: 'user', content: req.cue, timestamp: 0 },
            ],
          },
          {
            apiKey: 'synthetic-fixture',
            fetch: guardedFetch,
            sessionId: lane,
            cacheRetention: 'short',
            disableContinuation: true,
            maxRetries: 0,
            maxTokens,
            signal,
            headers: { 'x-session-id': lane },
            onPayload(raw) {
              return { ...(raw as object), provider: routing(id) };
            },
            onProviderStreamEvent(raw) {
              usage.observe(raw);
            },
          },
        );
        for await (const event of stream) {
          signal.throwIfAborted();
          if (event.type === 'error')
            throw Error('Provider stream failed for ' + req.seat + '.');
          if (event.type === 'text_delta') {
            text += event.delta;
            delta(event.delta);
          }
          if (event.type === 'done') done = event.reason === 'stop';
        }
        signal.throwIfAborted();
        if (
          !done ||
          !usage.complete() ||
          (!id.startsWith('anthropic/') && !wireDone) ||
          !text.trim()
        )
          throw Error('Incomplete provider stream for ' + req.seat + '.');
        charge = usage.reported();
        return { text, read: usage.read, written: usage.written };
      } finally {
        signal.removeEventListener('abort', cancel);
        lease.finish(signal.aborted ? null : charge);
      }
    },
  };
}
