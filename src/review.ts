import type { SourceFile, Diagnostic } from 'typescript';
import { createRequire } from 'node:module';
import { realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { capture } from './review-input.ts';
import type { CapturedFile } from './review-input.ts';
import type { Finding, ReviewSnapshot } from './review-council.ts';

const parserPath = fileURLToPath(
  new URL('../node_modules/typescript/lib/typescript.js', import.meta.url),
);
if (realpathSync(parserPath) !== parserPath)
  throw Error('A local Quorum TypeScript installation is required.');
const ts: typeof import('typescript') = createRequire(import.meta.url)(
  parserPath,
);
function admitsNumber(
  type: import('typescript').TypeNode | undefined,
): boolean {
  if (!type) return true;
  if (ts.isUnionTypeNode(type)) return type.types.some(admitsNumber);
  if (ts.isParenthesizedTypeNode(type)) return admitsNumber(type.type);
  return (
    type.kind === ts.SyntaxKind.NumberKeyword ||
    type.kind === ts.SyntaxKind.AnyKeyword ||
    type.kind === ts.SyntaxKind.UnknownKeyword ||
    (ts.isLiteralTypeNode(type) &&
      ts.isNumericLiteral(type.literal) &&
      Number(type.literal.text) === 0)
  );
}
function returns(file: string, text: string) {
  // Parse supplied bytes only. Never create a Program, load tsconfig, resolve imports or emit.
  const ast = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
  if (
    (ast as SourceFile & { parseDiagnostics: readonly Diagnostic[] })
      .parseDiagnostics.length
  )
    throw Error('Cannot analyze malformed JS/TS: ' + file);
  const found = new Map<
    string,
    { op: string; arg: string; literal: string; offset: number; line: number }
  >();
  const seen = new Set<string>();
  for (const stmt of ast.statements) {
    if (!ts.isFunctionDeclaration(stmt) || !stmt.name || !stmt.body) continue;
    const name = stmt.name.text;
    if (seen.has(name)) {
      found.delete(name);
      continue;
    }
    seen.add(name);
    const body = stmt.body.statements;
    if (body.length !== 1 || !ts.isReturnStatement(body[0])) continue;
    const expr = body[0].expression;
    if (
      !expr ||
      !ts.isBinaryExpression(expr) ||
      !ts.isIdentifier(expr.left) ||
      !ts.isNumericLiteral(expr.right)
    )
      continue;
    const arg = expr.left.text;
    const parameter = stmt.parameters.find(
      (p) => ts.isIdentifier(p.name) && p.name.text === arg,
    );
    if (!parameter || !admitsNumber(parameter.type)) continue;
    const op = expr.operatorToken.getText(ast);
    const literal = expr.right.getText(ast);
    if (!['??', '||'].includes(op) || !/^[1-9][0-9]{0,8}$/.test(literal))
      continue;
    const offset = expr.operatorToken.getStart(ast);
    found.set(name, {
      op,
      arg,
      literal,
      offset,
      line: ast.getLineAndCharacterOfPosition(offset).line + 1,
    });
  }
  return found;
}
function proposedPatch(file: CapturedFile, mod: Map<number, string>) {
  if (!mod.size) return '';
  const lines = file.after.slice(0, -1).split('\n');
  const ranges: { lo: number; hi: number }[] = [];
  for (const i of [...mod.keys()].sort((a, b) => a - b)) {
    const lo = Math.max(0, i - 3),
      hi = Math.min(lines.length, i + 4);
    const prior = ranges.at(-1);
    if (prior && lo <= prior.hi) prior.hi = Math.max(prior.hi, hi);
    else ranges.push({ lo, hi });
  }
  const out = [
    'diff --git a/' + file.path + ' b/' + file.path,
    '--- a/' + file.path,
    '+++ b/' + file.path,
  ];
  for (const { lo, hi } of ranges) {
    out.push(
      '@@ -' +
        (lo + 1) +
        ',' +
        (hi - lo) +
        ' +' +
        (lo + 1) +
        ',' +
        (hi - lo) +
        ' @@',
    );
    for (let i = lo; i < hi; i++)
      if (mod.has(i)) out.push('-' + lines[i], '+' + mod.get(i));
      else out.push(' ' + lines[i]);
  }
  return out.join('\n') + '\n';
}
export function prepareReview(
  repo: string,
  patch: string,
  scope: string[],
  check: string | undefined,
  root?: string,
) {
  if (check !== undefined && check !== 'fallback-zero')
    throw Error('Available fixture check: fallback-zero.');
  const captured = capture(repo, patch, scope, root);
  const review: ReviewSnapshot = {
    version: 1,
    repo: captured.repo,
    repoRoot: captured.repoRoot,
    patchHash: captured.patchHash,
    check: !!check,
    files: [],
    findings: [],
  };
  let suggestion = '';
  for (const f of captured.files) {
    const old = returns(f.path, f.before),
      fresh = returns(f.path, f.after);
    const before = f.before.split('\n'),
      after = f.after.split('\n');
    const sample = (numbers: Set<number>, rows: string[], mark: string) =>
      [...numbers]
        .slice(0, 2)
        .map((n) => mark + n + '  ' + rows[n - 1].slice(0, 140));
    review.files.push({
      path: f.path,
      oldId: f.oldId,
      newId: f.newId,
      added: f.added,
      removed: f.removed,
      sample: [
        ...sample(f.oldLines, before, '−'),
        ...sample(f.lines, after, '+'),
      ],
    });
    const changes = new Map<number, string>();
    for (const [name, b] of fresh) {
      const a = old.get(name);
      if (
        a?.op !== '??' ||
        b.op !== '||' ||
        a.arg !== b.arg ||
        a.literal !== b.literal ||
        !f.lines.has(b.line) ||
        !f.oldLines.has(a.line)
      )
        continue;
      if (review.findings.length >= 12)
        throw Error('More than 12 findings; narrow the scope.');
      const fallback = Number(b.literal);
      const finding: Finding = {
        path: f.path,
        name,
        line: b.line,
        oldLine: a.line,
        before: a.arg + ' ?? ' + a.literal,
        after: b.arg + ' || ' + b.literal,
        fallback,
      };
      review.findings.push(finding);
      const idx = b.line - 1,
        column = b.offset - (f.after.lastIndexOf('\n', b.offset - 1) + 1);
      const line = changes.get(idx) ?? after[idx];
      changes.set(idx, line.slice(0, column) + '??' + line.slice(column + 2));
    }
    suggestion += proposedPatch(f, changes);
  }
  if (check && review.findings.length) {
    const worker = fileURLToPath(
      new URL('./fallback-fixture.cjs', import.meta.url),
    );
    const raw = execFileSync(
      process.execPath,
      [
        '--permission',
        '--no-addons',
        '--disallow-code-generation-from-strings',
        '--max-old-space-size=32',
        '--allow-fs-read=' + worker,
        worker,
        ...review.findings.map((f) => String(f.fallback)),
      ],
      {
        cwd: captured.root,
        env: {},
        timeout: 2500,
        maxBuffer: 4096,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows) || rows.length !== review.findings.length)
      throw Error('Invalid fixture result.');
    review.findings.forEach((f, i) => {
      const row = rows[i];
      if (row?.input !== 0 || row.before !== 0 || row.after !== f.fallback)
        throw Error('Unexpected fixed check result.');
      f.observation = row;
    });
  }
  return { review, suggestion, root: captured.root };
}
