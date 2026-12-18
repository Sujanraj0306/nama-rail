// Local server: API + built web app on one port, in-memory database, tick every 2 s.
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { handler: hotels } = await import('./handlers/hotels');
const WEB = join(import.meta.dirname, '../../apps/web/dist');
const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.svg': 'image/svg+xml' };
createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://x');
  if (url.pathname.startsWith('/api/')) {
    let body = ''; for await (const c of req) body += c;
    const r: any = await handler({ requestContext: { http: { method: req.method } }, headers: req.headers as any, rawPath: url.pathname, body: body || undefined, queryStringParameters: Object.fromEntries(url.searchParams) } as any);
    res.writeHead(r.statusCode, r.headers ?? {}); res.end(r.body); return;
  }
  let f = join(WEB, url.pathname);
  if (!existsSync(f) || !extname(f)) f = join(WEB, 'index.html');
  res.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream' }); res.end(readFileSync(f));
}).listen(Number(process.env.PORT ?? 3001), () => console.log('local on', process.env.PORT ?? 3001));
let ticking = false; // one tick at a time, like the Lambda schedule (a slow tick must not overlap the next)
setInterval(() => { if (ticking) return; ticking = true; tick().catch((e) => console.error(e)).finally(() => { ticking = false; }); }, 2000);
let hotelsBusy = false; // OpenStreetMap hotels, one run at a time (the Lambda version runs every 2 minutes)
setInterval(() => { if (hotelsBusy) return; hotelsBusy = true; hotels().catch((e) => console.error(e)).finally(() => { hotelsBusy = false; }); }, 15000);
