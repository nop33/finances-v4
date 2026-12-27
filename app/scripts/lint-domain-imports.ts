import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export type ImportIssue = { file: string; spec: string };

export function extractModuleSpecifiers(source: string): string[] {
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^\\:])\/\/.*$/gm, '$1');
  const specs: string[] = [];
  const patterns = [
    /\bfrom\s+['"]([^'"]+)['"]/g,
    /\bimport\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /\brequire\s*\(\s*['"]([^'"]+)['"]\s*\)/g,
    /^\s*import\s+['"]([^'"]+)['"]/gm
  ];
  for (const re of patterns) {
    for (const match of stripped.matchAll(re)) {
      if (match[1]) specs.push(match[1]);
    }
  }
  return specs;
}

export function isAllowedDomainImport(fromFile: string, spec: string, domainRoot: string): boolean {
  if (!spec.startsWith('.')) return false;
  const resolved = resolve(dirname(fromFile), spec);
  const root = resolve(domainRoot);
  return resolved === root || resolved.startsWith(root + sep);
}

export function listDomainSourceFiles(domainRoot: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(p);
        continue;
      }
      if (!ent.isFile() || !ent.name.endsWith('.ts')) continue;
      if (ent.name.endsWith('.test.ts') || ent.name.endsWith('.d.ts')) continue;
      out.push(p);
    }
  };
  walk(domainRoot);
  return out.sort();
}

export function lintDomainDir(domainRoot: string): ImportIssue[] {
  const root = resolve(domainRoot);
  const issues: ImportIssue[] = [];
  for (const file of listDomainSourceFiles(root)) {
    const source = readFileSync(file, 'utf8');
    for (const spec of extractModuleSpecifiers(source)) {
      if (!isAllowedDomainImport(file, spec, root)) {
        issues.push({ file, spec });
      }
    }
  }
  return issues;
}

export function domainRootFromThisFile(metaUrl: string = import.meta.url): string {
  return fileURLToPath(new URL('../../domain', metaUrl));
}

export function uiRootFromThisFile(metaUrl: string = import.meta.url): string {
  return fileURLToPath(new URL('../../ui', metaUrl));
}

export function isUiAppImport(fromFile: string, spec: string): boolean {
  if (!spec.startsWith('.')) return false;
  if (basename(fromFile) === 'app.ts') return false;
  const resolved = resolve(dirname(fromFile), spec);
  const name = basename(resolved).replace(/\.js$/, '.ts');
  return name === 'app.ts';
}

export function resolveUiImport(fromFile: string, spec: string, uiRoot: string): string | null {
  if (!spec.startsWith('.')) return null;
  const resolved = resolve(dirname(fromFile), spec);
  const tsPath = resolved.endsWith('.js')
    ? resolved.slice(0, -3) + '.ts'
    : resolved.endsWith('.ts')
      ? resolved
      : `${resolved}.ts`;
  const root = resolve(uiRoot);
  if (tsPath !== root && !tsPath.startsWith(root + sep)) return null;
  return tsPath;
}

export function findImportCycles(edges: Map<string, string[]>): string[][] {
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const node of edges.keys()) color.set(node, WHITE);
  for (const dests of edges.values()) {
    for (const dest of dests) {
      if (!color.has(dest)) color.set(dest, WHITE);
    }
  }
  const cycles: string[][] = [];

  function dfs(node: string, stack: string[]): void {
    color.set(node, GRAY);
    for (const next of edges.get(node) ?? []) {
      const state = color.get(next) ?? WHITE;
      if (state === GRAY) {
        const idx = stack.indexOf(next);
        cycles.push(idx >= 0 ? [...stack.slice(idx), next] : [node, next]);
      } else if (state === WHITE) {
        dfs(next, [...stack, next]);
      }
    }
    color.set(node, BLACK);
  }

  for (const node of color.keys()) {
    if (color.get(node) === WHITE) dfs(node, [node]);
  }
  return cycles;
}

export type UiIssue =
  | { kind: 'app-import'; file: string; spec: string }
  | { kind: 'cycle'; files: string[] };

export function lintUiDir(uiRoot: string): UiIssue[] {
  const root = resolve(uiRoot);
  const files = listDomainSourceFiles(root);
  const fileSet = new Set(files);
  const issues: UiIssue[] = [];
  const edges = new Map<string, string[]>();
  for (const file of files) edges.set(file, []);

  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const spec of extractModuleSpecifiers(source)) {
      if (isUiAppImport(file, spec)) {
        issues.push({ kind: 'app-import', file, spec });
      }
      const dest = resolveUiImport(file, spec, root);
      if (!dest || !fileSet.has(dest) || !existsSync(dest)) continue;
      edges.get(file)!.push(dest);
    }
  }

  for (const cycle of findImportCycles(edges)) {
    issues.push({ kind: 'cycle', files: cycle });
  }
  return issues;
}

function reportUiIssues(issues: UiIssue[]): void {
  for (const issue of issues) {
    if (issue.kind === 'app-import') {
      console.error(`${relative(process.cwd(), issue.file)}: ui may not import '${issue.spec}'`);
      continue;
    }
    const path = issue.files.map((file) => relative(process.cwd(), file)).join(' -> ');
    console.error(`ui import cycle: ${path}`);
  }
}

function main(): void {
  const domainOnly = Boolean(process.argv[2]);
  const domainRoot = domainOnly ? resolve(process.argv[2]!) : domainRootFromThisFile();
  const domainIssues = lintDomainDir(domainRoot);
  if (domainIssues.length > 0) {
    for (const issue of domainIssues) {
      console.error(`${relative(process.cwd(), issue.file)}: domain may not import '${issue.spec}'`);
    }
    process.exitCode = 1;
  } else {
    const n = listDomainSourceFiles(domainRoot).length;
    console.log(`ok: ${n} domain file${n === 1 ? '' : 's'}, no external imports`);
  }

  if (domainOnly) return;

  const uiRoot = uiRootFromThisFile();
  const uiIssues = lintUiDir(uiRoot);
  if (uiIssues.length > 0) {
    reportUiIssues(uiIssues);
    process.exitCode = 1;
    return;
  }
  const n = listDomainSourceFiles(uiRoot).length;
  console.log(`ok: ${n} ui file${n === 1 ? '' : 's'}, no app.ts imports, no cycles`);
}

const invoked =
  Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invoked) main();
