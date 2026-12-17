import { test, expect } from 'bun:test';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { object } from '../src/engine/policy.ts';

test('CLI exits, multiple files, policy precedence, valid outputs and Action annotations', () => {
  const dir = mkdtempSync(join(tmpdir(),'ddlwatch-'));
  const a = join(dir,'first migration.sql'), b = join(dir,'second.sql'), p = join(dir,'policy.json');
  function run(...args: string[]) {
    const result = Bun.spawnSync([process.execPath,'src/cli.ts','check',...args]);
    return { status:result.exitCode, text:result.stdout.toString() };
  }
  try {
    writeFileSync(a, 'ALTER TABLE users ADD COLUMN initials text;');
    writeFileSync(b, 'TRUNCATE users;');
    writeFileSync(p, JSON.stringify({ failOn:'medium' }));
    expect(run(a).status).toBe(0);
    expect(run(a,'--policy',p).status).toBe(1);
    expect(run(a,'--policy',p,'--fail-on','high').status).toBe(0);
    expect(run(a,'--fail-on','low').status).toBe(1);
    const result = run(a,b,'--format','json','--pg','17');
    expect(result.status).toBe(1);
    expect(JSON.parse(result.text).map((r:{pg:number;failed:boolean}) => [r.pg,r.failed])).toEqual([[17,false],[17,true]]);
    expect(JSON.parse(run(b,'--format','sarif').text).version).toBe('2.1.0');
    expect(run(b,'--format','markdown').text).toContain('### DDLWatch');
    expect(run('--format','github','--',b).text).toContain('title=DW014');
    for (const args of [[],[a,'--pg','18'],[a,'--format','yaml'],[a,'--fail-on','never'],[a+'missing']]) expect(run(...args).status).toBe(2);
    const action = Bun.YAML.parse(readFileSync('action.yml','utf8'));
    if (!object(action) || !object(action.runs) || !Array.isArray(action.runs.steps)) throw new Error('Missing action steps');
    const step = action.runs.steps.at(-1);
    if (!object(step) || typeof step.run !== 'string') throw new Error('Missing check script');
    const actionRun = Bun.spawnSync(['bash','-c',step.run], { env: { ...process.env, GITHUB_ACTION_PATH: process.cwd(), PATTERNS: `${dir}/*.sql`, PG:'16', POLICY:'', FAIL_ON:'medium' } });
    expect(actionRun.exitCode).toBe(1);
    expect(actionRun.stdout.toString()).toContain('first migration.sql,line=1,title=DW009');
    expect(actionRun.stdout.toString()).toContain('second.sql,line=1,title=DW014');
  } finally { rmSync(dir,{recursive:true}); }
});

test('MCP stdio negotiates, omits notification replies, exposes both tools and handles JSON-RPC errors', () => {
  const lines = [
    { id:0, method:'initialize', params:{protocolVersion:'2025-03-26'} },
    { method:'notifications/initialized' }, { id:1, method:'tools/list' },
    { id:2, method:'tools/call', params:{name:'check_postgres_migration',arguments:{sql:'DROP TABLE widgets;',pg:15}} },
    { id:3, method:'tools/call', params:{name:'explain_ddl_rule',arguments:{id:'DW013'}} },
    { id:4, method:'unknown' }, { id:5, method:'tools/call', params:{name:'explain_ddl_rule',arguments:{id:'toString'}} }
  ].map(msg => JSON.stringify({jsonrpc:'2.0',...msg})).join('\n') + '\n{\n';
  const runtimes = [[process.execPath,'src/cli.ts','mcp']];
  if (Bun.which('node') && Number(Bun.spawnSync(['node','-p','process.versions.node.split(".")[0]']).stdout.toString()) >= 24) runtimes.push(['node','src/mcp.ts']);
  for (const cmd of runtimes) {
    const proc = Bun.spawnSync(cmd, {stdin:Buffer.from(lines)});
    expect(proc.exitCode).toBe(0);
    const replies = proc.stdout.toString().trim().split('\n').map(s => JSON.parse(s));
    expect(replies.map(r => r.id)).toEqual([0,1,2,3,4,5,null]);
    expect(replies[0].result.protocolVersion).toBe('2025-03-26');
    expect(replies[1].result.tools.map((t:{name:string}) => t.name)).toEqual(['check_postgres_migration','explain_ddl_rule']);
    expect(JSON.parse(replies[2].result.content[0].text).findings[0].id).toBe('DW013');
    expect(JSON.parse(replies[3].result.content[0].text).why).toContain('backup');
    expect(replies.slice(4).map(r => r.error.code)).toEqual([-32601,-32602,-32700]);
  }
});
