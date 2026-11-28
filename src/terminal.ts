import { stripVTControlCharacters } from 'node:util';
import type { Event } from './journal.ts';
import { controlLine, formatVerdict } from './protocol.ts';
import { seats } from './council.ts';

export function clean(s: string) {
  return stripVTControlCharacters(s).replace(
    /[\x00-\x09\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
    '',
  );
}
export class Terminal {
  private out = process.stdout;
  private color = Boolean(
    this.out.isTTY &&
      !('NO_COLOR' in process.env) &&
      process.env.TERM !== 'dumb',
  );
  private timer?: NodeJS.Timeout;
  private busy = false;
  private speaking = false;
  private directive = '';
  private atStart = true;
  private showText(raw: string, finish = false) {
    for (const part of clean(raw).split(/(?<=\n)/)) {
      if (this.directive || (this.atStart && part.startsWith('@')))
        this.directive += part;
      else this.out.write(part);
      this.atStart = part.endsWith('\n');
      if (this.atStart) this.flushDirective();
    }
    if (finish) {
      this.flushDirective();
      this.atStart = true;
    }
  }
  private flushDirective() {
    if (this.directive && !controlLine(this.directive)) {
      this.out.write(this.directive);
    }
    this.directive = '';
  }
  private estimated = 0;
  private reviewing = false;
  private reported: number | null = null;
  replay: boolean;
  constructor(replay = false) {
    this.replay = replay;
  }
  private tint(code: string, s: string) {
    return this.color ? '\x1b[' + code + 'm' + s + '\x1b[0m' : s;
  }
  private line(s = '') {
    this.out.write(s + '\n');
  }
  private seat(s: string) {
    return this.tint(
      ({ Ada: '36', Lin: '33', Ren: '35' } as Record<string, string>)[s] ??
        '37',
      s,
    );
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.busy && this.color) this.out.write('\r\x1b[2K');
    this.busy = false;
  }
  private wait(label: string) {
    if (this.replay || !this.color) return;
    const frames = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏';
    let i = 0;
    const draw = () =>
      this.out.write(
        '\r' + this.tint('2', frames[i++ % frames.length] + ' ' + label),
      );
    this.busy = true;
    draw();
    this.timer = setInterval(draw, 95);
    this.timer.unref();
  }
  event = (e: Event) => {
    if (e.type === 'usage') {
      this.estimated += e.usage.estimatedReusableTokens;
      if (e.usage.reportedRead !== null)
        this.reported = (this.reported ?? 0) + e.usage.reportedRead;
      return;
    }
    this.stop();
    if (e.type !== 'delta' && this.speaking) {
      this.showText('', true);
      this.line();
      this.speaking = false;
    }
    switch (e.type) {
      case 'session': {
        const c = e.config;
        this.reviewing = c.mode === 'review';
        this.line(
          this.tint('1', this.replay ? 'QUORUM' : 'BEMA') +
            '  /  ' +
            (this.replay ? 'replay · ' : '') +
            (c.mode === 'demo'
              ? 'offline demo'
              : c.mode === 'review'
                ? 'offline diff review'
                : c.mode === 'provider-check'
                  ? 'offline provider check'
                  : 'OpenRouter'),
        );
        this.line(
          this.tint(
            '2',
            '─'.repeat(
              Math.min(64, Math.max(12, (this.out.columns ?? 64) - 1)),
            ),
          ),
        );
        seats.forEach((s, i) =>
          this.line(
            this.seat(s) + ' '.repeat(5 - s.length) + '  ' + clean(c.models[i]),
          ),
        );
        this.line(
          this.tint(
            '2',
            c.turns +
              ' turns · ' +
              c.calls +
              ' calls max · ' +
              c.policy +
              ' arbitration · fixture ' +
              (c.fixture ? 'allowed' : 'locked'),
          ),
        );
        break;
      }
      case 'topic':
        this.line();
        this.line(this.tint('1', 'You') + '  ' + clean(e.text));
        break;
      case 'reserved':
        if (e.kind === 'ballot') this.wait('Collecting private ballots');
        else
          this.wait(
            e.kind === 'speech'
              ? 'Waiting for first token'
              : 'Choosing a speaker',
          );
        break;
      case 'ballots':
        this.line();
        this.line(
          this.tint('2', 'Ballots  ') +
            e.ballots
              .map(
                (b) =>
                  clean(b.seat) +
                  ' ' +
                  clean(b.intent) +
                  (b.to ? ' → ' + clean(b.to) : ''),
              )
              .join('  ·  '),
        );
        if (e.missed?.length)
          this.line(
            'Missing ballots  ' +
              e.missed
                .map((m) => clean(m.seat) + ' ' + clean(m.reason))
                .join(' · '),
          );
        break;
      case 'floor':
        this.line(
          this.tint('1', 'Floor  ') +
            this.seat(e.seat) +
            '  ' +
            this.tint('2', clean(e.reason)),
        );
        break;
      case 'delta':
        this.speaking = true;
        this.showText(e.text);
        break;
      case 'fixture':
        this.line(this.tint('2', 'Fixture · ') + clean(e.result));
        break;
      case 'check':
        this.line(
          'Check  firstOr.length · ' +
            (e.allowed
              ? e.cases
                  .map(
                    (x) => clean(x.name) + ' ' + (x.passed ? 'PASS' : 'FAIL'),
                  )
                  .join(' · ')
              : 'permission denied'),
        );
        break;
      case 'yield':
        if (e.question)
          this.line(
            'Question  ' +
              e.seat +
              ' → ' +
              e.question.to +
              ' · ' +
              clean(e.question.text),
          );
        if (e.proposal) this.line('Proposal  ' + clean(e.proposal));
        this.line(
          this.tint('2', 'Floor released') +
            (e.to ? '  →  ' + this.seat(e.to) + ' invited' : ''),
        );
        break;
      case 'interrupted':
        this.line('Paused · ' + clean(e.reason));
        break;
      case 'idle':
        this.line();
        if (e.verdict) this.line(clean(formatVerdict(e.verdict)));
        this.line(this.tint('1', 'Floor open') + '  ' + clean(e.reason));
        if (this.reviewing) {
          this.line('Offline rules · 0 model calls');
          break;
        }
        this.line(
          this.tint(
            '2',
            'Prefix reuse estimate ≈ ' +
              this.estimated +
              ' tokens · reported cache reads ' +
              (this.reported ?? 'unavailable'),
          ),
        );
        break;
    }
  };
}
