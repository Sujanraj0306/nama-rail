import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';

const TABLE = process.env.TABLE ?? 'nama-rail';
export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

export type Item = Record<string, any> & { pk: string; sk: string };

// LOCAL_DB=1 keeps everything in memory, for local runs and end-to-end tests.
const mem = process.env.LOCAL_DB ? new Map<string, Item>() : null;
const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
export async function put(item: Item) { if (mem) { mem.set(item.pk + '\u0000' + item.sk, clone(item)); return; } await ddb.send(new PutCommand({ TableName: TABLE, Item: item })); }
/** consistent: a strongly consistent read (sees a write that just finished, e.g. the other half of a double tap) */
export async function get<T = Item>(pk: string, sk: string, consistent = false): Promise<T | undefined> {
  if (mem) return clone(mem.get(pk + '\u0000' + sk)) as T | undefined;
  return (await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk, sk }, ...(consistent ? { ConsistentRead: true } : {}) }))).Item as T | undefined;
}
export async function del(pk: string, sk: string) { if (mem) { mem.delete(pk + '\u0000' + sk); return; } await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk, sk } })); }
export async function query<T = Item>(pk: string, prefix?: string, opts: { limit?: number; desc?: boolean; since?: string; consistent?: boolean } = {}): Promise<T[]> {
  if (mem) {
    let rows = [...mem.values()].filter((i) => i.pk === pk && (opts.since ? i.sk >= opts.since : !prefix || i.sk.startsWith(prefix))).sort((a, b) => (a.sk < b.sk ? -1 : 1));
    if (opts.desc) rows.reverse();
    if (opts.limit) rows = rows.slice(0, opts.limit);
    return clone(rows) as T[];
  }
  const names: Record<string, string> = { '#pk': 'pk' };
  const vals: Record<string, any> = { ':pk': pk };
  let cond = '#pk = :pk';
  if (opts.since) { names['#sk'] = 'sk'; vals[':s'] = opts.since; cond += ' AND #sk >= :s'; }
  else if (prefix) { names['#sk'] = 'sk'; vals[':p'] = prefix; cond += ' AND begins_with(#sk, :p)'; }
  const r = await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: cond, ExpressionAttributeNames: names, ExpressionAttributeValues: vals, Limit: opts.limit, ScanIndexForward: !opts.desc, ...(opts.consistent ? { ConsistentRead: true } : {}) }));
  return (r.Items ?? []) as T[];
}
/**
 * Atomic counter: adds `by` to attribute `n` of (pk, sk) and returns the new value. With `below`, the add happens only
 * while the current value is under it (one conditional write, so parallel callers never overshoot); null means refused.
 */
export async function incr(pk: string, sk: string, opts: { by?: number; below?: number; ttl?: number } = {}): Promise<number | null> {
  const by = opts.by ?? 1;
  if (mem) {
    const cur = mem.get(pk + '\u0000' + sk);
    if (opts.below !== undefined && (cur?.n ?? 0) >= opts.below) return null;
    const n = (cur?.n ?? 0) + by;
    mem.set(pk + '\u0000' + sk, { ...cur, pk, sk, n, ...(opts.ttl ? { ttl: opts.ttl } : {}) });
    return n;
  }
  try {
    const r = await ddb.send(new UpdateCommand({
      TableName: TABLE, Key: { pk, sk },
      UpdateExpression: opts.ttl ? 'ADD #n :by SET #t = :t' : 'ADD #n :by',
      ConditionExpression: opts.below !== undefined ? 'attribute_not_exists(#n) OR #n < :below' : undefined,
      ExpressionAttributeNames: { '#n': 'n', ...(opts.ttl ? { '#t': 'ttl' } : {}) },
      ExpressionAttributeValues: { ':by': by, ...(opts.ttl ? { ':t': opts.ttl } : {}), ...(opts.below !== undefined ? { ':below': opts.below } : {}) },
      ReturnValues: 'UPDATED_NEW',
    }));
    return Number(r.Attributes?.n ?? 0);
  } catch (e: any) {
    if (e?.name === 'ConditionalCheckFailedException') return null;
    throw e;
  }
}
/**
 * Put only while attribute `attr` still holds `was` (undefined: not set yet). With `mustExist` the item must already be
 * there, so a write never brings back an item someone deleted. False when another writer got there first.
 */
export async function putIf(item: Item, attr: string, was: number | undefined, mustExist: boolean): Promise<boolean> {
  if (mem) {
    const cur = mem.get(item.pk + '\u0000' + item.sk);
    if ((mustExist && !cur) || cur?.[attr] !== was) return false;
    mem.set(item.pk + '\u0000' + item.sk, clone(item));
    return true;
  }
  const cond = was !== undefined ? '#a = :was' : mustExist ? 'attribute_exists(pk) AND attribute_not_exists(#a)' : 'attribute_not_exists(#a)';
  try {
    await ddb.send(new PutCommand({ TableName: TABLE, Item: item, ConditionExpression: cond, ExpressionAttributeNames: { '#a': attr }, ...(was !== undefined ? { ExpressionAttributeValues: { ':was': was } } : {}) }));
    return true;
  } catch (e: any) {
    if (e?.name === 'ConditionalCheckFailedException') return false;
    throw e;
  }
}
/** Active trips are listed under one partition so the tick can find them cheaply. */
export const ACTIVE = 'ACTIVE';
export const ttl = (days: number) => Math.floor(Date.now() / 1000) + days * 86400;
