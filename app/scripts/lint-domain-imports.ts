import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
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

function main(): void {
  const domainRoot = process.argv[2] ? resolve(process.argv[2]) : domainRootFromThisFile();
  const issues = lintDomainDir(domainRoot);
  if (issues.length > 0) {
    for (const issue of issues) {
      console.error(`${relative(process.cwd(), issue.file)}: domain may not import '${issue.spec}'`);
    }
    process.exitCode = 1;
    return;
  }
  const n = listDomainSourceFiles(domainRoot).length;
  console.log(`ok: ${n} domain file${n === 1 ? '' : 's'}, no external imports`);
}

const invoked =
  Boolean(process.argv[1]) && resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]);
if (invoked) main();
