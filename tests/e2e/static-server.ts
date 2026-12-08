// Static server for tests/fixtures/site. Loopback only, port chosen by the OS.

import { createServer, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export interface StaticSite {
  baseURL: string;
  close(): Promise<void>;
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

export async function startStaticSite(root: string): Promise<StaticSite> {
  const rootWithSep = root.endsWith(path.sep) ? root : root + path.sep;
  const server = createServer((req, res) => {
    void serve(root, rootWithSep, req.url ?? '/', res);
  });
  await listen(server);
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('The fixture site did not bind a TCP port.');
  return {
    baseURL: `http://127.0.0.1:${addr.port}`,
    async close() {
      server.closeAllConnections?.();
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    },
  };
}

async function serve(
  root: string,
  rootWithSep: string,
  rawUrl: string,
  res: ServerResponse,
): Promise<void> {
  let pathname: string;
  try {
    pathname = decodeURIComponent(new URL(rawUrl, 'http://127.0.0.1').pathname);
  } catch {
    text(res, 400, 'bad path');
    return;
  }
  const parts = pathname.replace(/^\/+/, '').split('/').filter((p) => p.length > 0);
  if (parts.some((p) => p === '..' || p === '.')) {
    text(res, 400, 'bad path');
    return;
  }
  const rel = parts.length === 0 ? 'index.html' : parts.join('/');
  const file = path.join(root, rel);
  if (file !== root && !file.startsWith(rootWithSep)) {
    text(res, 403, 'forbidden');
    return;
  }
  try {
    const data = await readFile(file);
    const type = TYPES[path.extname(file)] ?? 'application/octet-stream';
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(data);
  } catch {
    text(res, 404, 'not found');
  }
}

function text(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function listen(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
}
