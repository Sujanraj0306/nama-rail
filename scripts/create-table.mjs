// Create the single table (for LocalStack / moto / a fresh account). Usage: TABLE=nama-rail node scripts/create-table.mjs
import { DynamoDBClient, CreateTableCommand, UpdateTimeToLiveCommand, DescribeTableCommand } from '@aws-sdk/client-dynamodb';
const c = new DynamoDBClient({}); const TableName = process.env.TABLE ?? 'nama-rail';
try { await c.send(new DescribeTableCommand({ TableName })); console.log('table exists', TableName); }
catch {
  await c.send(new CreateTableCommand({ TableName, BillingMode: 'PAY_PER_REQUEST', AttributeDefinitions: [{ AttributeName: 'pk', AttributeType: 'S' }, { AttributeName: 'sk', AttributeType: 'S' }], KeySchema: [{ AttributeName: 'pk', KeyType: 'HASH' }, { AttributeName: 'sk', KeyType: 'RANGE' }] }));
  await new Promise((r) => setTimeout(r, 1500));
  await c.send(new UpdateTimeToLiveCommand({ TableName, TimeToLiveSpecification: { AttributeName: 'ttl', Enabled: true } })).catch(() => {});
  console.log('table created', TableName);
}
