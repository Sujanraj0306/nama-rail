// One Node server: API + web app + a tick every minute. Runs on EC2, on a laptop, or against LocalStack/moto.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const WEB = process.env.WEB_DIR ?? join(process.cwd(), 'apps/web/dist');
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.svg': 'image/svg+xml' };
createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      let body = ''; for await (const c of req) body += c;
      const r: any = await handler({ requestContext: { http: { method: req.method } }, rawPath: url.pathname, body: body || undefined, queryStringParameters: Object.fromEntries(url.searchParams) } as any);
      res.writeHead(r.statusCode, r.headers ?? {}); res.end(r.body); return;
    }
    let f = join(WEB, url.pathname.replace(/\.\.+/g, ''));
    if (!f.startsWith(WEB) || !existsSync(f) || !extname(f)) f = join(WEB, 'index.html');
    const ext = extname(f);
    res.writeHead(200, { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': ext === '.html' || f.endsWith('sw.js') ? 'no-cache' : 'public, max-age=31536000, immutable' });
    res.end(readFileSync(f));
  } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }
}).listen(Number(process.env.PORT ?? 3001), () => console.log('Nama Rail on', process.env.PORT ?? 3001));
let running = false;
setInterval(async () => { if (running) return; running = true; try { await tick(); } catch (e) { console.error('tick', e); } finally { running = false; } }, Number(process.env.TICK_MS ?? 60000));
