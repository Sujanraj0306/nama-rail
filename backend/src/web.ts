// Serves the built web app (apps/web/dist) from the Node server, or from the API Lambda when there is no CloudFront.
import { readFileSync, existsSync } from 'node:fs';
import { join, extname } from 'node:path';

const TYPES: Record<string, string> = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json', '.svg': 'image/svg+xml' };

// Unknown routes get index.html (single-page app); '..' is stripped so paths can't leave the folder.
export function webFile(dir: string, pathname: string) {
  let f = join(dir, pathname.replace(/\.\.+/g, ''));
  if (!f.startsWith(dir) || !existsSync(f) || !extname(f)) f = join(dir, 'index.html');
  const ext = extname(f);
  // trip pages carry the trip's full-access token in their URL (/t/<token>): no browser may send it on in a Referer
  return { body: readFileSync(f), headers: { 'content-type': TYPES[ext] ?? 'application/octet-stream', 'cache-control': ext === '.html' || f.endsWith('sw.js') ? 'no-cache' : 'public, max-age=31536000, immutable', 'referrer-policy': 'strict-origin-when-cross-origin' } };
}
