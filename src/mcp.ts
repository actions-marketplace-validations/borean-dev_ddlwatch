import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { analyze } from './engine/index.ts';
import { rules, type RuleId } from './engine/rules.ts';
import { object, validVersion, policy } from './engine/policy.ts';

const protocols = ['2025-11-25','2025-06-18','2025-03-26','2024-11-05'];
const tools = [
  { name: 'check_postgres_migration', description: 'Analyze PostgreSQL migration SQL without executing it. Returns lock timeline, findings and phased rewrite.',
    inputSchema: { type: 'object', required: ['sql'], properties: { sql: { type: 'string' }, pg: { type: 'integer', minimum: 14, maximum: 17 }, policy: { type: 'object' } }, additionalProperties: false } },
  { name: 'explain_ddl_rule', description: 'Explain a stable DDLWatch rule ID.', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', enum: Object.keys(rules) } }, additionalProperties: false } },
];
export function rpc(line: string) {
  let request: unknown;
  try { request = JSON.parse(line); } catch { return { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
  if (!object(request) || request.jsonrpc !== '2.0' || typeof request.method !== 'string' ||
      ('id' in request && request.id !== null && !['number','string'].includes(typeof request.id))) {
    return { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid request' } };
  }
  if (!('id' in request)) return;
  const { id, method } = request, base = { jsonrpc: '2.0', id };
  const params = object(request.params) ? request.params : {};
  if (method === 'initialize') return { ...base, result: {
    protocolVersion: protocols.find(v => v === params.protocolVersion) ?? protocols[0],
    capabilities: { tools: {} }, serverInfo: { name: 'ddlwatch', version: '1.0.0' }
  } };
  if (method === 'ping') return { ...base, result: {} };
  if (method === 'tools/list') return { ...base, result: { tools } };
  if (method !== 'tools/call') return { ...base, error: { code: -32601, message: 'Method not found' } };
  const args = object(params.arguments) ? params.arguments : {};
  let output;
  try {
    if (params?.name === 'check_postgres_migration' && typeof args?.sql === 'string' && args.sql.length <= 1000000 && (args.pg === undefined || validVersion(args.pg))) {
      output = analyze(args.sql, { pg: args.pg, policy: policy(args.policy ?? {}) });
    } else if (params?.name === 'explain_ddl_rule' && typeof args?.id === 'string' && Object.hasOwn(rules, args.id)) {
      output = { id: args.id, ...rules[args.id as RuleId] };
    }
  } catch (error) {
    if (error instanceof SyntaxError) return { ...base, result: { isError: true, content: [{ type: 'text', text: error.message }] } };
  }
  if (!output) return { ...base, error: { code: -32602, message: 'Invalid tool or arguments' } };
  return { ...base, result: { content: [{ type: 'text', text: JSON.stringify(output) }] } };
}
export async function serveMcp() {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of lines) {
    const reply = rpc(line);
    if (reply && !process.stdout.write(JSON.stringify(reply) + '\n')) await once(process.stdout, 'drain');
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await serveMcp();
