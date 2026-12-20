import { beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./db', () => import('./testing/memdb'));
import { store } from './testing/memdb';
const { handler } = await import('./handlers/api');
const { scrubPath } = await import('./bugs');
const post = async (body: any, ip = '1.2.3.4') => {
  const r: any = await handler({ requestContext: { http: { method: 'POST', sourceIp: ip } }, rawPath: '/api/bugs', body: JSON.stringify(body), headers: {}, queryStringParameters: {} } as any);
  return { status: r.statusCode, body: JSON.parse(r.body) };
};
const rows = () => [...store.values()].filter((x: any) => String(x.pk).startsWith('BUG#')) as any[];

describe('bug reports', () => {
  beforeEach(() => store.clear());
  it('stores a report for 90 days with trip tokens cut from the page and the error; logs no text', async () => {
    const logs: string[] = []; const spy = vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); });
    const r = await post({ what: 'The map froze near Erode', steps: 'Opened my trip', contact: 'a@b.co', page: '/t/AbCdEf123456?tab=map', error: 'TypeError at /t/AbCdEf123456', version: 'x', lang: 'en' });
    spy.mockRestore();
    expect(r.status).toBe(200);
    expect(r.body.id).toMatch(/^[0-9a-f]{10}$/);
    const [row] = rows();
    expect(row).toMatchObject({ what: 'The map froze near Erode', contact: 'a@b.co', page: '/t/…?tab=map', error: 'TypeError at /t/…' });
    expect(row.ttl - Math.floor(Date.now() / 1000)).toBeGreaterThan(89 * 86400);
    expect(logs.join('\n')).not.toMatch(/map froze|a@b\.co|AbCdEf/);
  });
  it('rejects empty text, a bad email, a large or non-image screenshot; 10 an hour per network', async () => {
    expect((await post({ what: 'hi' })).status).toBe(400);
    expect((await post({ what: 'Something broke', contact: 'not-an-email' })).status).toBe(400);
    expect((await post({ what: 'Something broke', image: 'data:text/html;base64,PGI+' })).status).toBe(400);
    expect((await post({ what: 'Something broke', image: 'data:image/jpeg;base64,' + 'A'.repeat(300_001) })).status).toBe(400);
    for (let i = 0; i < 10; i++) expect((await post({ what: 'Report number ' + i }, '9.9.9.9')).status).toBe(200);
    expect((await post({ what: 'One too many' }, '9.9.9.9')).status).toBe(429);
  });
  it('scrubPath cuts trip and family tokens', () => {
    expect(scrubPath('/f/XyZ987654321 and ?token=abc&x=1')).toBe('/f/… and ?token=…&x=1');
  });
});
