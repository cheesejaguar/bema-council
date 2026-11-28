import { setTimeout as delay } from 'node:timers/promises';
export const fixtureFetch: typeof fetch = async (input, init) => {
  const req = new Request(input, init),
    url = new URL(req.url);
  req.signal.throwIfAborted();
  const body = await req.json();
  const lane = req.headers.get('x-session-id') ?? 'decision';
  if (url.pathname === '/api/alpha/decisions')
    return Response.json({
      answers: {
        floor: { type: 'choice', choice: 'Lin' },
      },
    });
  const anthropic = url.pathname === '/api/v1/messages';
  if (!anthropic && url.pathname !== '/api/v1/chat/completions')
    throw Error('Unexpected provider route');
  const [, seat, kind] = lane.match(/-(Ada|Lin|Ren)-(speech|ballot)$/) ?? [];
  if (!seat) throw Error('Missing sticky session identity');
  const later = JSON.stringify(body.messages).includes('fixture reply');
  const text =
    kind === 'speech'
      ? 'One fixture reply.\n@handoff Ren'
      : JSON.stringify({
          intent: later ? 'abstain' : 'request',
          reason: 'Review the fixture.',
        });
  let chunks;
  if (anthropic) {
    chunks = [
      {
        type: 'message_start',
        message: {
          id: 'msg_local',
          role: 'assistant',
          type: 'message',
          model: body.model,
          content: [],
          usage: {
            input_tokens: 80,
            output_tokens: 0,
            cache_read_input_tokens: 7,
            cache_creation_input_tokens: 3,
          },
        },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'text', text: '' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text },
      },
      { type: 'content_block_stop', index: 0 },
      {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn' },
        usage: { output_tokens: 12, cost: 0.00012, is_byok: false },
      },
      { type: 'message_stop' },
    ].map((e) => 'event: ' + e.type + '\ndata: ' + JSON.stringify(e) + '\n\n');
  } else {
    chunks = [
      {
        choices: [
          {
            index: 0,
            delta: { role: 'assistant', content: text },
            finish_reason: null,
          },
        ],
      },
      {
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage: {
          cost: 0.00012,
          is_byok: false,
          prompt_tokens: 80,
          completion_tokens: 12,
          prompt_tokens_details: { cached_tokens: 7, cache_write_tokens: 3 },
        },
      },
    ].map(
      (e) =>
        'data: ' +
        JSON.stringify({
          id: 'local',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          ...e,
        }) +
        '\n\n',
    );
    chunks.push('data: [DONE]\n\n');
  }
  if (seat === 'Ada') await delay(15);
  return new Response(chunks.join(''), {
    headers: { 'content-type': 'text/event-stream' },
  });
};
