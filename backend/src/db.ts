import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { DeleteCommand, DynamoDBDocumentClient, GetCommand, PutCommand, QueryCommand } from '@aws-sdk/lib-dynamodb';

const TABLE = process.env.TABLE ?? 'nama-rail';
export const ddb = DynamoDBDocumentClient.from(new DynamoDBClient({}), { marshallOptions: { removeUndefinedValues: true } });

export type Item = Record<string, any> & { pk: string; sk: string };

// LOCAL_DB=1 keeps everything in memory, for local runs and end-to-end tests.
const mem = process.env.LOCAL_DB ? new Map<string, Item>() : null;
const clone = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
export async function put(item: Item) { if (mem) { mem.set(item.pk + '\u0000' + item.sk, clone(item)); return; } await ddb.send(new PutCommand({ TableName: TABLE, Item: item })); }
export async function get<T = Item>(pk: string, sk: string): Promise<T | undefined> {
  if (mem) return clone(mem.get(pk + '\u0000' + sk)) as T | undefined;
  return (await ddb.send(new GetCommand({ TableName: TABLE, Key: { pk, sk } }))).Item as T | undefined;
}
export async function del(pk: string, sk: string) { if (mem) { mem.delete(pk + '\u0000' + sk); return; } await ddb.send(new DeleteCommand({ TableName: TABLE, Key: { pk, sk } })); }
export async function query<T = Item>(pk: string, prefix?: string, opts: { limit?: number; desc?: boolean; since?: string } = {}): Promise<T[]> {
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
  const r = await ddb.send(new QueryCommand({ TableName: TABLE, KeyConditionExpression: cond, ExpressionAttributeNames: names, ExpressionAttributeValues: vals, Limit: opts.limit, ScanIndexForward: !opts.desc }));
  return (r.Items ?? []) as T[];
}
/** Active trips are listed under one partition so the tick can find them cheaply. */
export const ACTIVE = 'ACTIVE';
export const ttl = (days: number) => Math.floor(Date.now() / 1000) + days * 86400;
