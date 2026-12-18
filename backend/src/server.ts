// One Node server: API + web app + a tick every minute. Runs on EC2, on a laptop, or against LocalStack/moto.
import { createServer } from 'node:http';
import { join } from 'node:path';
import { webFile } from './web';
// Simulated AWS: create the table on start (LocalStack / moto). Real AWS creates it with CloudFormation.
if (process.env.CREATE_TABLE) {
  const { DynamoDBClient, CreateTableCommand, DescribeTableCommand } = await import('@aws-sdk/client-dynamodb');
  const c = new DynamoDBClient({}); const TableName = process.env.TABLE ?? 'nama-rail';
  for (let i = 0; i < 30; i++) {
    try { await c.send(new DescribeTableCommand({ TableName })); break; }
    catch (e: any) {
      if (e?.name === 'ResourceNotFoundException') { await c.send(new CreateTableCommand({ TableName, BillingMode: 'PAY_PER_REQUEST', AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }], KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] })); break; }
      await new Promise((r) => setTimeout(r, 2000)); // simulator still starting
    }
  }
}
const { handler } = await import('./handlers/api');
const { handler: tick } = await import('./handlers/tick');
const { handler: hotels } = await import('./handlers/hotels');
const WEB = process.env.WEB_DIR ?? join(process.cwd(), 'apps/web/dist');
createServer(async (req, res) => {
  try {
    const url = new URL(req.url!, 'http://x');
    if (url.pathname.startsWith('/api/')) {
      let body = ''; for await (const c of req) body += c;
      const r: any = await handler({ requestContext: { http: { method: req.method } }, headers: req.headers as any, rawPath: url.pathname, body: body || undefined, queryStringParameters: Object.fromEntries(url.searchParams) } as any);
      res.writeHead(r.statusCode, r.headers ?? {}); res.end(r.body); return;
    }
    const w = webFile(WEB, url.pathname);
    res.writeHead(200, w.headers); res.end(w.body);
  } catch (e) { console.error(e); if (!res.headersSent) res.writeHead(500); res.end(); }
}).listen(Number(process.env.PORT ?? 3001), () => console.log('Nama Rail on', process.env.PORT ?? 3001));
let running = false;
setInterval(async () => { if (running) return; running = true; try { await tick(); } catch (e) { console.error('tick', e); } finally { running = false; } }, Number(process.env.TICK_MS ?? 60000));
let hotelsBusy = false; // OpenStreetMap hotels every 2 minutes, like the HotelsFn Lambda
setInterval(async () => { if (hotelsBusy) return; hotelsBusy = true; try { await hotels(); } catch (e) { console.error('hotels', e); } finally { hotelsBusy = false; } }, 120000);
