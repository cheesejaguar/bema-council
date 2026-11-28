import { verifyRecord } from './verify-record.ts';

// Structural subset of Pi's extension API. A Quorum installation need not install Pi.
type VerifyCommandContext = {
  cwd: string;
  ui: { notify(text: string, level: 'info' | 'error'): void };
};
type CommandHost = {
  registerCommand(
    name: string,
    command: {
      description: string;
      handler: (args: string, ctx: VerifyCommandContext) => Promise<void>;
    },
  ): void;
};
export default function registerVerifier(pi: CommandHost) {
  pi.registerCommand('quorum-verify', {
    description:
      'Verify one local Quorum decision file and display its JSON summary',
    async handler(args, ctx) {
      const path = args.trim();
      const summary = verifyRecord(path ? [path] : [], ctx.cwd);
      ctx.ui.notify(
        JSON.stringify(summary),
        summary.exitCode === 0 ? 'info' : 'error',
      );
    },
  });
}
