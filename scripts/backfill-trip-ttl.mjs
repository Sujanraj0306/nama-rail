// One-off: trips saved before trips got a TTL (commit 064551d) are never deleted, though /privacy says 30 days after the
// journey. This sets the same TTL trips.ts sets: 30 days after the last arrival (+6 h), or after creation if later.
// Dry run by default (lists what it would change); --apply writes, only where no ttl exists yet. Needs the owner's OK.
// Usage: TABLE=<table name> AWS_REGION=<region> node scripts/backfill-trip-ttl.mjs [--apply]
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DynamoDBDocumentClient, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const TableName = process.env.TABLE;
if (!TableName) { console.error('Set TABLE to the table name (see the stack resources).'); process.exit(1); }
const apply = process.argv.includes('--apply');
const db = DynamoDBDocumentClient.from(new DynamoDBClient({}));
const KEEP_DAYS = 30, H6 = 6 * 3_600_000;

let start, n = 0, changed = 0;
do {
  const r = await db.send(new ScanCommand({
    TableName, ExclusiveStartKey: start,
    FilterExpression: 'begins_with(pk, :t) AND sk = :m AND attribute_not_exists(#ttl)',
    ExpressionAttributeNames: { '#ttl': 'ttl' }, ExpressionAttributeValues: { ':t': 'TRIP#', ':m': 'META' },
    ProjectionExpression: 'pk, sk, legs, createdAt',
  }));
  for (const t of r.Items ?? []) {
    n++;
    const arr = (t.legs ?? []).map((l) => Number(l.schedArr) || 0);
    const end = Math.max(...arr, Number(t.createdAt) || 0) + H6;
    const ttl = Math.floor(end / 1000) + KEEP_DAYS * 86400;
    console.log(`${apply ? 'set' : 'would set'} ttl ${new Date(ttl * 1000).toISOString().slice(0, 10)} on ${String(t.pk).slice(0, 9)}…`); // token cut short
    if (!apply) continue;
    try {
      await db.send(new UpdateCommand({ TableName, Key: { pk: t.pk, sk: t.sk }, UpdateExpression: 'SET #ttl = :v', ConditionExpression: 'attribute_exists(pk) AND attribute_not_exists(#ttl)', ExpressionAttributeNames: { '#ttl': 'ttl' }, ExpressionAttributeValues: { ':v': ttl } }));
      changed++;
    } catch (e) { if (e?.name !== 'ConditionalCheckFailedException') throw e; }
  }
  start = r.LastEvaluatedKey;
} while (start);
console.log(`${n} trips without a ttl${apply ? `, ${changed} updated` : ' (dry run: add --apply to write)'}`);
