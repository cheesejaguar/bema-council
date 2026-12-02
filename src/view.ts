import { relative } from 'node:path';
import { seats } from './council.ts';
import type { Seat } from './council.ts';
import type { Event } from './journal.ts';
import { controlLine, formatVerdict } from './protocol.ts';
import { clean } from './terminal.ts';

const clusters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function cells(s: string) {
  const cp = s.codePointAt(0) ?? 0;
  if (/^[\p{Mark}\u200d\ufe0f]+$/u.test(s)) return 0;
  if (
    /\p{Extended_Pictographic}|\p{Regional_Indicator}/u.test(s) ||
    (cp >= 0x1100 &&
      (cp <= 0x115f ||
        (cp >= 0x2e80 && cp <= 0xa4cf) ||
        (cp >= 0xac00 && cp <= 0xd7a3) ||
        (cp >= 0xf900 && cp <= 0xfaff) ||
        (cp >= 0xfe10 && cp <= 0xfe6f) ||
        (cp >= 0xff01 && cp <= 0xff60) ||
        cp >= 0x20000))
  )
    return 2;
  return 1;
}
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let row = '',
      used = 0;
    for (const token of paragraph.match(/\s+|\S+/gu) ?? []) {
      const glyphs = [...clusters.segment(token)].map((x) => x.segment);
      const length = glyphs.reduce((n, s) => n + cells(s), 0);
      if (used && !/^\s/u.test(token) && used + length > width) {
        lines.push(row.trimEnd());
        row = '';
        used = 0;
      }
      for (const glyph of glyphs) {
        const w = cells(glyph);
        if (used + w > width) {
          lines.push(row.trimEnd());
          row = '';
          used = 0;
        }
        if (!used && glyph === ' ' && token === ' ') continue;
        row += glyph;
        used += w;
      }
    }
    lines.push(row.trimEnd());
  }
  return lines;
}
const ansi = (s: string, code: string, color: boolean) =>
  color ? '\x1b[' + code + 'm' + s + '\x1b[0m' : s;
const quote = (s: string) =>
  /^[a-zA-Z0-9_./-]+$/.test(s) ? s : "'" + s.replaceAll("'", "'\\''") + "'";
type Block = { label: string; text: string };
export class CouncilView {
  private out = process.stdout;
  private color = !('NO_COLOR' in process.env);
  private rows: string[] = [];
  private blocks: Block[] = [];
  private current?: Block;
  private mode = 'offline demo';
  private turns = 0;
  private limit = 0;
  private floor: Seat | null = null;
  private invited: Seat | null = null;
  private objections: string[] = [];
  private stage = 'Ready';
  private waiting = false;
  private dir: string;
  private renderTimer?: NodeJS.Timeout;
  private closed = false;
  private savedInput?: () => void;
  private estimated = 0;
  private reported: number | null = null;
  private decision = '';
  private lastReason = '';
  private onResize = () => {
    this.rows = [];
    this.paint();
  };
  constructor(dir: string) {
    this.dir = dir;
    this.out.write('\x1b[?1049h\x1b[?25l\x1b[2J');
    this.out.on('resize', this.onResize);
  }
  private add(label: string, text: string) {
    const block = { label, text: clean(text) };
    this.blocks.push(block);
    return block;
  }
  event = (e: Event) => {
    switch (e.type) {
      case 'session':
        this.mode =
          e.config.mode === 'live'
            ? 'OpenRouter'
            : e.config.mode === 'provider-check'
              ? 'offline provider check'
              : e.config.mode === 'review'
                ? 'offline diff review'
                : 'offline demo';
        this.limit = e.config.turns;
        seats.forEach((s, i) => this.add('', s + '  ' + e.config.models[i]));
        this.add(
          '',
          e.config.policy +
            ' arbitration · ' +
            e.config.calls +
            ' calls max · fixture ' +
            (e.config.fixture ? 'allowed' : 'locked'),
        );
        break;
      case 'topic':
        this.decision = '';
        this.add('You', e.text);
        this.invited = null;
        this.stage = 'Ready';
        break;
      case 'reserved':
        this.stage =
          e.kind === 'ballot'
            ? 'Collecting ballots'
            : e.kind === 'speech'
              ? 'Waiting for reply'
              : 'Choosing a speaker';
        break;
      case 'ballots':
        this.objections = e.ballots
          .filter((b) => b.intent === 'objection')
          .map((b) => b.seat + (b.to ? ' → ' + b.to : ''));
        this.add(
          'Ballots',
          e.ballots
            .map((b) => b.seat + ' ' + b.intent + (b.to ? ' → ' + b.to : ''))
            .join(' · '),
        );
        break;
      case 'floor':
        this.floor = e.seat;
        this.invited = null;
        this.turns++;
        this.stage = 'Speaking';
        this.add('Floor · ' + e.seat, e.reason);
        this.current = this.add(e.seat, '');
        break;
      case 'delta':
        if (this.current) this.current.text += clean(e.text);
        this.stage = 'Speaking';
        break;
      case 'usage':
        this.estimated += e.usage.estimatedReusableTokens;
        if (e.usage.reportedRead !== null)
          this.reported = (this.reported ?? 0) + e.usage.reportedRead;
        break;
      case 'fixture':
        this.add('Fixture', e.result);
        break;
      case 'check':
        this.add(
          'Check · firstOr.length',
          e.allowed
            ? e.cases
                .map((x) => x.name + ' ' + (x.passed ? 'PASS' : 'FAIL'))
                .join(' · ')
            : 'Permission denied.',
        );
        break;
      case 'yield':
        if (e.question)
          this.add(
            'Question · ' + e.seat + ' → ' + e.question.to,
            e.question.text,
          );
        if (e.proposal) this.add('Proposal', e.proposal);
        this.floor = null;
        this.invited = e.to ?? e.question?.to ?? null;
        this.current = undefined;
        this.stage = 'Floor released';
        break;
      case 'idle':
        if (e.verdict) this.decision = clean(formatVerdict(e.verdict));
        this.floor = null;
        this.stage = clean(e.reason);
        this.lastReason = this.stage;
        break;
      case 'interrupted':
        this.floor = null;
        this.current = undefined;
        this.stage = clean(e.reason);
        this.lastReason = this.stage;
        break;
    }
    this.queue();
  };
  private queue() {
    if (!this.closed && !this.renderTimer)
      this.renderTimer = setTimeout(() => {
        this.renderTimer = undefined;
        this.paint();
      }, 16);
  }
  private paint() {
    if (this.closed) return;
    const width = Math.max(1, (this.out.columns || 80) - 1),
      height = Math.max(1, this.out.rows || 24);
    const styled = (s: string, c: string) => ansi(s, c, this.color);
    const head = [styled(wrap('BEMA  /  ' + this.mode, width)[0], '1;36')];
    head.push(
      ...wrap(
        'Floor  ' +
          (this.floor ?? 'open') +
          '   ·   Turn ' +
          this.turns +
          '/' +
          this.limit,
        width,
      ).map((s) =>
        styled(
          s,
          this.floor
            ? ({ Ada: '1;36', Lin: '1;33', Ren: '1;35' } as const)[this.floor]
            : '1',
        ),
      ),
    );
    if (this.invited)
      head.push(
        ...wrap('Handoff  → ' + this.invited + ' invited', width).map((s) =>
          styled(s, '36'),
        ),
      );
    if (this.objections.length)
      head.push(
        ...wrap('Objection  ' + this.objections.join(', '), width).map((s) =>
          styled(s, '33'),
        ),
      );
    head.push(styled('─'.repeat(width), '2'));
    const foot = [
      styled('─'.repeat(width), '2'),
      ...wrap(
        this.waiting
          ? 'Enter  next round   q  pause'
          : this.stage + '   ·   Ctrl-C to stop',
        width,
      ),
    ];
    const room = Math.max(0, height - head.length - foot.length);
    const body: string[] = [];
    // Only lay out the visible tail of the transcript.
    for (let i = this.blocks.length - 1; i >= 0 && body.length < room; i--) {
      const b = this.blocks[i];
      const content = b.text
        .split('\n')
        .filter(
          (line) =>
            !controlLine(line) &&
            !(
              b === this.current &&
              line.startsWith('@') &&
              !line.includes(' ')
            ),
        )
        .join('\n')
        .trimEnd();
      const lines = wrap(content, width);
      if (b.label)
        lines.unshift(
          styled(
            b.label,
            (
              { Ada: '1;36', Lin: '1;33', Ren: '1;35' } as Record<
                string,
                string
              >
            )[b.label] ?? '1',
          ),
        );
      body.unshift(...lines);
      if (i > 0) body.unshift('');
    }
    const view = [
      ...head,
      ...(room ? body.slice(-room) : []),
      ...Array(Math.max(0, room - body.length)).fill(''),
      ...foot,
    ].slice(0, height);
    let frame = '';
    for (let i = 0; i < view.length; i++)
      if (view[i] !== this.rows[i])
        frame += '\x1b[' + (i + 1) + ';1H\x1b[2K' + view[i];
    this.rows = view;
    if (frame) this.out.write(frame);
  }
  async nextRound(): Promise<boolean> {
    this.waiting = true;
    this.paint();
    const input = process.stdin,
      raw = input.isRaw;
    return new Promise<boolean>((resolve) => {
      const finish = (advance: boolean) => {
        input.off('data', onKey);
        input.off('end', onEnd);
        input.setRawMode(raw === true);
        input.pause();
        this.waiting = false;
        this.savedInput = undefined;
        resolve(advance);
      };
      const onEnd = () => finish(false);
      const onKey = (chunk: Buffer | string) => {
        const key = String(chunk);
        if (key.includes('\x03')) {
          process.emit('SIGINT', 'SIGINT');
          return;
        }
        if (/[qQ\x04]/.test(key)) finish(false);
        else if (/[\r\n]/.test(key)) finish(true);
      };
      this.savedInput = () => finish(false);
      input.setRawMode(true);
      input.on('data', onKey);
      input.once('end', onEnd);
      input.resume();
    });
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.savedInput?.();
    clearTimeout(this.renderTimer);
    this.out.off('resize', this.onResize);
    this.out.write('\x1b[?25h\x1b[?1049l');
    const cli =
      'node ' +
      quote(relative(process.cwd(), process.argv[1]) || process.argv[1]);
    const dir = quote(relative(process.cwd(), this.dir) || '.');
    this.out.write(
      'BEMA  /  ' +
        this.mode +
        '\nFloor open  ' +
        clean(this.lastReason || this.stage) +
        '\n',
    );
    if (this.decision) this.out.write(this.decision + '\n');
    if (this.invited)
      this.out.write('Handoff  → ' + this.invited + ' invited\n');
    if (this.mode === 'offline diff review')
      this.out.write('Offline rules · 0 model calls\n');
    else
      this.out.write(
        'Estimated reusable tokens ≈ ' +
          this.estimated +
          ' · reported cache reads ' +
          (this.reported ?? 'unavailable') +
          '\n',
      );
    this.out.write('Replay  ' + clean(cli + ' replay ' + dir) + '\n');
    if (this.turns < this.limit)
      this.out.write(
        'Resume  ' +
          clean(
            cli +
              ' resume ' +
              dir +
              (this.mode === 'OpenRouter' ? ' --live' : '') +
              ' --step',
          ) +
          '\n',
      );
  }
}
