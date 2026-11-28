const count = (n: unknown): n is number =>
  typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
type Wire = {
  cost?: unknown;
  is_byok?: unknown;
  prompt_tokens?: unknown;
  completion_tokens?: unknown;
  input_tokens?: unknown;
  output_tokens?: unknown;
  cache_read_input_tokens?: unknown;
  cache_creation_input_tokens?: unknown;
  prompt_tokens_details?: {
    cached_tokens?: unknown;
    cache_write_tokens?: unknown;
  };
};
export class WireUsage {
  read: number | null = null;
  written: number | null = null;
  private invalidRead = false;
  private invalidWrite = false;
  private input: number | null = null;
  private output: number | null = null;
  private cost: number | null = null;
  private bad = false;
  private tooEarly = false;
  private ended = false;
  private stop = false;
  observe(raw: unknown) {
    const e = raw as {
      type?: string;
      usage?: Wire;
      message?: { usage?: Wire };
      choices?: { finish_reason?: string | null }[];
      delta?: { stop_reason?: string };
    };
    if (!e || typeof e !== 'object') return;
    if (e.choices?.some((c) => c.finish_reason === 'stop')) {
      this.stop = true;
      this.ended = true;
    }
    if (e.type === 'message_delta' && e.delta?.stop_reason === 'end_turn')
      this.stop = true;
    if (e.type === 'message_stop') this.ended = true;
    const u = e.usage ?? e.message?.usage;
    if (!u || typeof u !== 'object') return;
    const counts = [
      [
        'input',
        Object.hasOwn(u, 'prompt_tokens') ? u.prompt_tokens : u.input_tokens,
      ],
      [
        'output',
        Object.hasOwn(u, 'completion_tokens')
          ? u.completion_tokens
          : u.output_tokens,
      ],
    ] as const;
    for (const [field, value] of counts)
      if (value !== undefined) {
        if (!count(value) || (this[field] !== null && value < this[field]!))
          this.bad = true;
        else this[field] = value;
      }
    const cached = u.prompt_tokens_details;
    if (
      cached !== undefined &&
      (cached === null || typeof cached !== 'object' || Array.isArray(cached))
    ) {
      this.invalidRead = true;
      this.invalidWrite = true;
      this.read = null;
      this.written = null;
    }
    const read =
      cached && Object.hasOwn(cached, 'cached_tokens')
        ? cached.cached_tokens
        : u.cache_read_input_tokens;
    const written =
      cached && Object.hasOwn(cached, 'cache_write_tokens')
        ? cached.cache_write_tokens
        : u.cache_creation_input_tokens;
    if (read !== undefined) {
      if (!count(read) || (this.read !== null && read < this.read))
        this.invalidRead = true;
      this.read = !this.invalidRead && count(read) ? read : null;
    }
    if (written !== undefined) {
      if (!count(written) || (this.written !== null && written < this.written))
        this.invalidWrite = true;
      this.written = !this.invalidWrite && count(written) ? written : null;
    }
    if (Object.hasOwn(u, 'cost')) {
      if (!this.stop) this.tooEarly = true;
      const n = u.cost;
      if (
        typeof n !== 'number' ||
        !Number.isFinite(n) ||
        n < 0 ||
        u.is_byok !== false
      ) {
        this.bad = true;
        return;
      }
      const amount = Math.ceil(n * 1000000);
      if (!count(amount) || (this.cost !== null && this.cost !== amount))
        this.bad = true;
      else this.cost = amount;
    }
  }
  complete() {
    return this.stop && this.ended;
  }
  reported() {
    return this.complete() &&
      !this.bad &&
      !this.invalidRead &&
      !this.invalidWrite &&
      !this.tooEarly &&
      this.input !== null &&
      this.output !== null
      ? this.cost
      : null;
  }
}
