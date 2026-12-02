import { readFileSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IncomingMessage, ServerResponse } from 'node:http';

const SRC_ROOT = fileURLToPath(new URL('../../ui', import.meta.url));
const JS_ROOT = fileURLToPath(new URL('../ui', import.meta.url));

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

function locate(pathname: string): string | null {
  if (pathname === '/' || pathname === '/index.html') {
    const index = join(SRC_ROOT, 'index.html');
    return isFile(index) ? index : null;
  }
  if (!pathname.startsWith('/ui/')) return null;
  const rest = pathname.slice('/ui/'.length);
  if (rest.includes('.test.')) return null;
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
