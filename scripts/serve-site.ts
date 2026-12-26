// Serves the built site the way production does: static files, the rewrites and headers from vercel.json, and the real
// /api/live function from the same bundle. No Vercel account or CLI is needed.
//
//   pnpm build && node scripts/serve-site.ts [--port 4173]
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { Readable } from 'node:stream';
import { pathToFileURL } from 'node:url';

const root = join(import.meta.dirname, '..');
const dist = join(root, 'apps/web/dist');
const bundle = join(root, 'apps/live/dist/handler.mjs');
const arg = process.argv.indexOf('--port');
const port = arg > 0 ? Number(process.argv[arg + 1]) : 4173;
for (const f of [join(dist, 'index.html'), bundle])
  if (!existsSync(f)) {
    console.error(`${f} is missing: run \`pnpm build\` first`);
    process.exit(2);
  }

const vercel = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')) as {
  rewrites: { source: string; destination: string }[];
  headers: { headers: { key: string; value: string }[] }[];
};
const headers = Object.fromEntries(vercel.headers.flatMap((h) => h.headers.map((x) => [x.key, x.value])));
const rewrites = vercel.rewrites.map((r) => ({ from: new RegExp(`^${r.source}$`), to: r.destination }));
const live = (
  (await import(pathToFileURL(bundle).href)) as { default: { fetch(r: Request): Promise<Response> } }
).default;

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.vtt': 'text/vtt; charset=utf-8',
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
};

const server = createServer((req, res) => {
  void (async () => {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
    if (url.pathname === '/api/live') {
      const body =
        req.method === 'POST' ? await new Response(Readable.toWeb(req) as ReadableStream).text() : undefined;
      const r = await live.fetch(
        new Request(url, {
          method: req.method ?? 'GET',
          headers: Object.entries(req.headers).filter((h): h is [string, string] => typeof h[1] === 'string'),
          ...(body === undefined ? {} : { body }),
        }),
      );
      const own: Record<string, string> = {};
      r.headers.forEach((value, key) => (own[key] = value));
      res.writeHead(r.status, { ...headers, ...own });
      if (!r.body) return void res.end();
      const stream = Readable.fromWeb(r.body as Parameters<typeof Readable.fromWeb>[0]);
      res.on('close', () => stream.destroy());
      stream.on('error', () => res.end());
      return void stream.pipe(res);
    }
    let path = decodeURIComponent(url.pathname);
    let file = normalize(join(dist, path));
    const served = () => file.startsWith(dist) && existsSync(file) && statSync(file).isFile();
    if (!served()) {
      const rule = rewrites.find((r) => r.from.test(path));
      if (rule) {
        path = rule.to;
        file = join(dist, path);
      }
    }
    if (!served()) {
      res.writeHead(404, { ...headers, 'content-type': 'text/plain; charset=utf-8' });
      return void res.end('Not found');
    }
    const bytes = readFileSync(file);
    const type = TYPES[extname(file)] ?? 'application/octet-stream';
    // video seeking needs byte ranges
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
    if (range) {
      const from = Number(range[1]);
      const to = Math.min(range[2] ? Number(range[2]) : bytes.length - 1, bytes.length - 1);
      res.writeHead(206, {
        ...headers,
        'content-type': type,
        'accept-ranges': 'bytes',
        'content-range': `bytes ${from}-${to}/${bytes.length}`,
        'content-length': to - from + 1,
      });
      return void res.end(bytes.subarray(from, to + 1));
    }
    res.writeHead(200, {
      ...headers,
      'content-type': type,
      'accept-ranges': 'bytes',
      'content-length': bytes.length,
    });
    res.end(req.method === 'HEAD' ? undefined : bytes);
  })().catch(() => {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  });
});
server.listen(port, '127.0.0.1', () => console.log(`Shortpaid is at http://localhost:${port}`));
