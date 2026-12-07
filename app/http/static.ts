import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, type Dirent } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { buildInfo } from './build.js';

const SRC_ROOT = fileURLToPath(new URL('../../ui', import.meta.url));
const JS_ROOT = fileURLToPath(new URL('../ui', import.meta.url));
const SW_VERSION_TOKEN = '__CACHE_VERSION__';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon'
};

const ROOT_FILES: Record<string, string> = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/manifest.webmanifest': 'manifest.webmanifest',
  '/sw.js': 'sw.js'
};

function contained(root: string, candidate: string): boolean {
  const base = resolve(root);
  const path = resolve(candidate);
  return path === base || path.startsWith(base + sep);
}

function safeResolve(root: string, rel: string): string | null {
  if (rel.includes('\0')) return null;
  if (rel.split(/[/\\]/).some((part) => part === '..' || part === '')) return null;
  const resolved = resolve(root, rel);
  if (!contained(root, resolved)) return null;
  return resolved;
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

const SHELL_EXT = new Set(['.html', '.css', '.js', '.svg', '.png', '.webmanifest']);

function listShellFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let ents: Dirent[];
    try {
      ents = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of ents) {
      const path = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(path);
        continue;
      }
      if (!ent.isFile() || ent.name.includes('.test.')) continue;
      if (!SHELL_EXT.has(extname(ent.name).toLowerCase())) continue;
      out.push(path);
    }
  };
  walk(root);
  return out;
}

function shellCacheVersion(): string {
  const hash = createHash('sha256');
  for (const file of [...listShellFiles(SRC_ROOT), ...listShellFiles(JS_ROOT)].sort()) {
    hash.update(file);
    hash.update(readFileSync(file));
  }
  return hash.digest('hex').slice(0, 12);
}

export function serviceWorkerCacheVersion(
  env: NodeJS.Dict<string | undefined> = process.env
): string {
  const sha = buildInfo(env).git_sha;
  return sha === 'dev' ? shellCacheVersion() : sha;
}

function stampServiceWorker(body: Buffer): Buffer {
  return Buffer.from(body.toString('utf8').replaceAll(SW_VERSION_TOKEN, serviceWorkerCacheVersion()));
}

function locate(pathname: string): string | null {
  const rootName = ROOT_FILES[pathname];
  if (rootName) {
    const file = join(SRC_ROOT, rootName);
    return isFile(file) ? file : null;
  }
  if (!pathname.startsWith('/ui/')) return null;
  const rest = pathname.slice('/ui/'.length);
  if (rest === 'sw.js' || rest.includes('.test.')) return null;
  const fromJs = safeResolve(JS_ROOT, rest);
  if (fromJs && isFile(fromJs)) return fromJs;
  const fromSrc = safeResolve(SRC_ROOT, rest);
  if (fromSrc && isFile(fromSrc)) return fromSrc;
  return null;
}

export function tryServeUi(req: IncomingMessage, res: ServerResponse): boolean {
  if ((req.method ?? 'GET') !== 'GET') return false;
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://127.0.0.1').pathname);
  } catch {
    return false;
  }
  if (pathname.includes('\0')) return false;
  const file = locate(pathname);
  if (!file) return false;
  const ext = extname(file).toLowerCase();
  const type = MIME[ext];
  if (!type) return false;
  let body: Buffer;
  try {
    body = readFileSync(file);
  } catch {
    return false;
  }
  if (pathname === '/sw.js') body = stampServiceWorker(body);
  res.writeHead(200, {
    'content-type': type,
    'content-length': body.length,
    'cache-control': ext === '.html' ? 'no-store' : 'no-cache'
  });
  res.end(body);
  return true;
}

export function uiRoots(): { src: string; js: string } {
  return { src: SRC_ROOT, js: JS_ROOT };
}
