#!/usr/bin/env node
import { pathToFileURL } from 'node:url';
import { fixtureFetch } from './provider-fixture.ts';
import { dispatchLease, restoreAccount, validCaps } from './spend.ts';
import { parseArgs } from 'node:util';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { reviewCouncil } from './review-council.ts';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import {
  defaults,
  jev,
  limits,
  local,
  modelList,
  prefixes,
} from './council.ts';
import type { Config } from './council.ts';
import { createSession, Journal, project, readLog } from './journal.ts';
import { discuss, topic } from './session.ts';
import { demo } from './provider.ts';
import { Deadline } from './protocol.ts';
import { clean, Terminal } from './terminal.ts';
import { CouncilView } from './view.ts';

const help = `Bema   A personal coding council

  bma benchmark run               Score the frozen synthetic development suite
  bma demo [--allow-fixture]      Watch a credential-free code review
  bma review --repo DIR --diff CHANGE.diff --file PATH [--check fallback-zero] [--patch]\n                                      Review a saved diff against scoped local files\n  bma provider-check [--run-microusd N --dispatch-microusd N]   Run local mock streams
  bma spend DIR                   Show the durable mock spend and cache receipt
  bma ask --live "topic"          Check live route eligibility (unqualified in this RC)
  bma resume DIR [--live]         Continue a saved discussion
  bma replay DIR                 Read a private session without model calls
  bma record preview DIR         Inspect exact redacted JSON and approval digest
  bma record export DIR --approve SHA256 --out NAME.quorum.json
  bma record verify FILE         Print a read-only JSON verification summary
  bma record replay FILE         Verify and read a standalone decision record
  bma models [filter]            Browse the local Pi OpenRouter catalog

  --version, -V       Print the installed version
  --models ID,ID,ID   Assign Ada, Lin and Ren distinct models at creation
  --turns N           Lifetime floor grants (1–8, default 6)
  --calls N           Lifetime provider calls (1–40, default 32)
  --root DIR          Directory for new sessions (default .quorum)
  --step              Pause before each round (interactive terminal)\n  --allow-fixture     Permit fixed firstOr observations and checks
  --jev               Exercise the local Jev decision fixture (provider-check)
  --topic TEXT        Add a follow-up on resume
  --live              Request a qualified live route (none qualified in this RC)`;
function number(v: string | undefined, def: number, max: number) {
  if (v === undefined) return def;
  if (!/^[1-9]\d*$/.test(v) || Number(v) > max)
    throw Error('Expected an integer between 1 and ' + max + '.');
  return Number(v);
}
export async function main(mockTransport: typeof fetch = fixtureFetch) {
  if (process.argv[2] === 'record') {
    const { recordCommand } = await import('./record-command.ts');
    recordCommand(process.argv.slice(3));
    return;
  }
  if (process.argv[2] === 'benchmark') {
    const { benchmark } = await import('./benchmark.ts');
    benchmark(process.argv.slice(3));
    return;
  }
  if (
    process.argv.length === 3 &&
    ['--version', '-V'].includes(process.argv[2])
  ) {
    const manifest = new URL('../package.json', import.meta.url);
    console.log(JSON.parse(readFileSync(manifest, 'utf8')).version);
    return;
  }
  const {
    values: v,
    positionals: p,
    tokens,
  } = parseArgs({
    tokens: true,
    allowPositionals: true,
    options: {
      repo: { type: 'string' },
      diff: { type: 'string' },
      file: { type: 'string', multiple: true },
      check: { type: 'string' },
      patch: { type: 'boolean' },
      step: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      live: { type: 'boolean' },
      'run-microusd': { type: 'string' },
      'dispatch-microusd': { type: 'string' },
      jev: { type: 'boolean' },
      'allow-fixture': { type: 'boolean' },
      root: { type: 'string' },
      models: { type: 'string' },
      turns: { type: 'string' },
      calls: { type: 'string' },
      topic: { type: 'string' },
    },
  });
  let [cmd, ...args] = p;
  if (v.help || cmd === 'help') {
    console.log(help);
    return;
  }
  if (!cmd && process.stdin.isTTY && process.stdout.isTTY) {
    const ui = createInterface({
      input: process.stdin,
      output: process.stdout,
    });
    try {
      console.log('BEMA   Personal coding council\n');
      cmd =
        (
          await ui.question(
            'Enter to start the offline demo, or type models / help › ',
          )
        ).trim() || 'demo';
    } finally {
      ui.close();
    }
    if (cmd === 'help') {
      console.log(help);
      return;
    }
  }
  cmd ??= 'demo';
  if (
    ![
      'demo',
      'models',
      'replay',
      'resume',
      'ask',
      'review',
      'provider-check',
      'spend',
    ].includes(cmd)
  )
    throw Error('Unknown command. Try bma --help.');
  const allowed: Record<string, string[]> = {
    review: ['repo', 'diff', 'file', 'check', 'patch', 'step', 'root'],
    spend: [],
    'provider-check': [
      'root',
      'step',
      'models',
      'turns',
      'calls',
      'jev',
      'run-microusd',
      'dispatch-microusd',
    ],
    demo: ['step', 'root', 'turns', 'calls', 'models', 'allow-fixture'],
    ask: [
      'step',
      'live',
      'jev',
      'root',
      'turns',
      'calls',
      'models',
      'allow-fixture',
    ],
    models: [],
    replay: [],
    resume: ['step', 'live', 'topic'],
  };
  for (const k of Object.keys(v))
    if (!allowed[cmd].includes(k))
      throw Error('--' + k + ' is unavailable for ' + cmd + '.');
  if (cmd === 'spend') {
    if (args.length !== 1)
      throw Error('spend requires one provider-check session.');
    const events = readLog(args[0]);
    project(events);
    const account = restoreAccount(events);
    const usage = events.filter((e) => e.type === 'usage');
    const observed = usage.flatMap((e) =>
      e.usage.reportedRead === null ? [] : [e.usage.reportedRead],
    );
    console.log(
      JSON.stringify(
        {
          ...account.summary(),
          cache: {
            completedReplies: usage.length,
            repliesWithObservedReads: observed.length,
            observedReadTokens: observed.length
              ? observed.reduce((a, b) => a + b, 0)
              : null,
            estimatedReusableTokens: usage.reduce(
              (s, e) => s + e.usage.estimatedReusableTokens,
              0,
            ),
          },
        },
        null,
        2,
      ),
    );
    return;
  }
  if (cmd === 'provider-check') {
    const options = tokens.flatMap((t) =>
      t.kind === 'option' ? [t.name] : [],
    );
    if (new Set(options).size !== options.length)
      throw Error('Repeated provider-check option.');
  }
  if (cmd === 'models') {
    if (args.length > 1) throw Error('Use one catalog filter.');
    const { catalog } = await import('./router.ts');
    console.log(
      catalog()
        .filter((id) => id.includes(args[0] ?? ''))
        .join('\n'),
    );
    return;
  }
  if (['replay', 'resume'].includes(cmd) && args.length !== 1)
    throw Error(cmd + ' requires one session directory.');
  if (cmd === 'replay') {
    if (
      args[0].endsWith('.quorum.json') &&
      !lstatSync(args[0], { throwIfNoEntry: false })?.isDirectory()
    ) {
      const { replayFile } = await import('./record-command.ts');
      replayFile(args[0]);
      return;
    }
    const events = readLog(args[0]);
    project(events);
    const t = new Terminal(true);
    events.forEach(t.event);
    t.stop();
    return;
  }
  if (cmd === 'demo' && args.length)
    throw Error('demo takes no topic; use ask for a live discussion.');
  if (v.step && (!process.stdin.isTTY || !process.stdout.isTTY))
    throw Error('--step requires an interactive terminal.');
  let captured:
    | ReturnType<typeof import('./review.ts').prepareReview>
    | undefined;
  if (cmd === 'review') {
    const singleton = new Set<string>();
    for (const token of tokens)
      if (token.kind === 'option' && token.name !== 'file') {
        if (singleton.has(token.name))
          throw Error('Repeated review option: --' + token.name);
        singleton.add(token.name);
      }
    if (args.length || !v.repo || !v.diff || !v.file?.length)
      throw Error('review requires --repo DIR --diff PATCH --file PATH.');
    const { prepareReview } = await import('./review.ts');
    captured = prepareReview(v.repo, v.diff, v.file, v.check, v.root);
  }
  const existing = cmd === 'resume' ? project(readLog(args[0])).config : null;
  const config: Config = existing ?? {
    id: randomUUID(),
    mode: captured
      ? 'review'
      : cmd === 'ask'
        ? 'live'
        : cmd === 'provider-check'
          ? 'provider-check'
          : 'demo',
    ...(cmd === 'provider-check'
      ? {
          spend: {
            tariff: 'fixture-v1' as const,
            runMicroUsd: number(v['run-microusd'], 50000, 1000000),
            dispatchMicroUsd: number(v['dispatch-microusd'], 10000, 1000000),
          },
        }
      : {}),
    ...(captured ? { review: captured.review } : {}),
    policy: v.jev ? 'jev' : 'local',
    models: captured
      ? ['offline/scope', 'offline/semantics', 'offline/evidence']
      : modelList(v.models?.split(',') ?? defaults),
    prefixes: prefixes(),
    fixture: Boolean(v['allow-fixture']),
    turns: number(v.turns, 6, limits.turns),
    calls: number(v.calls, 32, limits.calls),
  };
  if (config.mode === 'provider-check' && !validCaps(config.spend))
    throw Error('Invalid spend caps.');
  if (config.mode === 'live' && !v.live)
    throw Error('Live discussion requires explicit --live authorization.');
  if (config.mode !== 'live' && v.live)
    throw Error('This is an offline session.');
  if (
    existing &&
    !['live', 'provider-check'].includes(existing.mode) &&
    v.topic
  )
    throw Error('Offline sessions use their captured topic.');
  const prompt = captured
    ? 'Review ' +
      captured.review.files.map((f) => f.path).join(', ') +
      ' in ' +
      captured.review.repo +
      '. Diff SHA-256 ' +
      captured.review.patchHash +
      '. Allowed fixture check: ' +
      (captured.review.check ? 'fallback-zero' : 'none') +
      '.'
    : cmd === 'provider-check'
      ? topic(
          args.join(' ') ||
            'Review a synthetic empty-list and zero-value fixture.',
        )
      : cmd === 'ask'
        ? topic(args.join(' '))
        : cmd === 'demo'
          ? 'Review firstOr: how should an empty list and a first value of zero behave?'
          : v.topic
            ? topic(v.topic)
            : null;
  let provider = config.review ? reviewCouncil(config.review) : demo,
    arbiter = local;
  if (config.mode === 'live')
    throw Error(
      'No verified live dispatch tariff in this release candidate. Use provider-check for offline streams. Legacy sessions support replay.',
    );
  if (config.mode === 'provider-check') {
    const { ensureModels } = await import('./router.ts');
    ensureModels(config.models);
  }
  const terminal = new Terminal();
  const dir = existing
    ? resolve(args[0])
    : createSession(captured?.root ?? resolve(v.root ?? '.quorum'));
  if (existing?.review) {
    const { within } = await import('./review-input.ts');
    if (within(existing.review.repoRoot, realpathSync(dir)))
      throw Error('A review writer must be outside the reviewed repository.');
  }
  let patchWritten = false;
  let view: CouncilView | undefined;
  const j = new Journal(dir, (event) =>
    view ? view.event(event) : terminal.event(event),
  );
  const initialLength = j.events.length;
  const interrupt = () => {
    terminal.stop();
    j.append({ type: 'interrupted', reason: 'Stopped by operator.' });
    view?.close();
    j.close();
    process.exit(130);
  };
  process.once('SIGINT', interrupt);
  process.once('SIGTERM', interrupt);
  try {
    if (existing?.mode === 'provider-check') {
      const last = j.events.at(-1);
      const localVerdict =
        last?.type === 'ballots' &&
        !last.missed?.length &&
        last.ballots.length === 3 &&
        last.ballots.every((b) => b.intent === 'abstain');
      if (last?.type !== 'idle' && (prompt || !localVerdict))
        throw Error(
          'Incomplete provider checkpoint. Use replay and spend to inspect the retained session.',
        );
      if (
        restoreAccount(j.events).summary().pending &&
        (prompt ||
          last?.type !== 'idle' ||
          last.reason === 'Paused by operator.')
      )
        throw Error(
          'Pending dispatch reservation. Use replay and spend to inspect the retained session.',
        );
    }
    if (
      process.stdin.isTTY &&
      process.stdout.isTTY &&
      process.env.TERM !== 'dumb'
    )
      view = new CouncilView(dir);
    if (config.mode === 'provider-check') {
      const { router } = await import('./router.ts');
      provider = router(j, mockTransport);
      if (config.policy === 'jev')
        arbiter = {
          async choose(input, signal) {
            const lease = dispatchLease(
              j,
              mockTransport,
              'typesafe/jev-1.13',
              'decision',
              1,
              signal,
            );
            try {
              return await jev('synthetic-fixture', lease.fetch).choose(
                input,
                signal,
              );
            } finally {
              lease.finish(null);
            }
          },
        };
    }
    if (existing) {
      if (view) {
        for (const event of j.events) view.event(event);
      } else {
        terminal.event(j.events[0]);
        for (const event of j.events)
          if (event.type === 'usage') terminal.event(event);
      }
      if (project(j.events).floor)
        j.append({
          type: 'interrupted',
          reason: 'Previous speaker interrupted.',
        });
    } else j.append({ type: 'session', config });
    if (v.patch && captured?.suggestion) {
      writeFileSync(resolve(dir, 'proposal.patch'), captured.suggestion, {
        flag: 'wx',
        mode: 0o600,
      });
      patchWritten = true;
    }
    if (!view) console.log('Session  ' + clean(dir));
    if (prompt) j.append({ type: 'topic', text: prompt });
    async function nextRound() {
      if (view) return view.nextRound();
      const ui = createInterface({
        input: process.stdin,
        output: process.stdout,
      });
      ui.once('SIGINT', interrupt);
      try {
        for (;;) {
          const choice = (await ui.question('↵  next ballot   ·   q  pause › '))
            .trim()
            .toLowerCase();
          if (choice === '' || choice === 'q') return choice === '';
        }
      } finally {
        ui.close();
      }
    }
    await discuss(j, provider, arbiter, v.step ? nextRound : undefined);
  } catch (e) {
    if (j.events.length > initialLength)
      j.append({
        type: 'interrupted',
        reason:
          e instanceof Deadline
            ? 'Provider deadline elapsed; late notifications discarded.'
            : 'Run stopped. Reserved calls remain charged to the local budget.',
      });
    throw e;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
    terminal.stop();
    view?.close();
    j.close();
    if (v.patch && captured && (patchWritten || !captured.suggestion))
      console.log(
        patchWritten
          ? 'Unapplied proposal  ' + clean(resolve(dir, 'proposal.patch'))
          : 'No supported correction to export.',
      );
  }
}
if (
  process.argv[1] &&
  pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url
)
  main().catch((e) => {
    console.error(
      'bma: ' + clean(e instanceof Error ? e.message : String(e)),
    );
    process.exitCode = 1;
  });
