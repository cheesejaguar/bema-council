import { appendFileSync } from 'node:fs';
import { main } from '../src/cli.ts';
import { fixtureFetch } from '../src/provider-fixture.ts';
// Tripwire on the default transport. The injected mock never forwards to it.
globalThis.fetch = async () => {
  throw Error('Unexpected network transport');
};
await main(async (input, init) => {
  const r = new Request(input, init),
    body = await r.clone().json(),
    lane = r.headers.get('x-session-id') ?? 'decision';
  if (process.env.QUORUM_CAPTURE)
    appendFileSync(
      process.env.QUORUM_CAPTURE,
      JSON.stringify({ lane, path: new URL(r.url).pathname, body }) + '\n',
    );
  if (
    process.env.QUORUM_FAULT &&
    lane.includes('-' + process.env.QUORUM_FAULT + '-')
  )
    return new Response('{}', { status: 503 });
  if (lane === 'decision' && process.env.QUORUM_CHOICE)
    return Response.json({
      answers: { floor: { type: 'choice', choice: process.env.QUORUM_CHOICE } },
    });
  const reply = await fixtureFetch(r);
  if (process.env.QUORUM_CACHE_ABSENT && lane !== 'decision') {
    const text = (await reply.text())
      .replaceAll('"cached_tokens":7', '"fixture_unused":7')
      .replaceAll('"cache_read_input_tokens":7', '"fixture_unused_read":7');
    return new Response(text, { headers: reply.headers });
  }
  return reply;
}).catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
