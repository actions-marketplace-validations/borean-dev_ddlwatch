#!/usr/bin/env bun
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { analyze } from './engine/index.ts';
import { format, formats, type Format } from './engine/export.ts';
import { policy } from './engine/policy.ts';
import { serveMcp } from './mcp.ts';

const usage = `ddlwatch check <files...> [--pg 16] [--format ${formats.join('|')}] [--policy file.json] [--fail-on high|medium|low]\nddlwatch mcp`;
const [command, ...args] = process.argv.slice(2);
try {
  if (command === 'mcp') await serveMcp();
  else if (command === '--help' || command === '-h') console.log(usage);
  else {
    const { positionals, values } = parseArgs({ args, allowPositionals: true, options: {
      pg: { type: 'string', default: '16' }, format: { type: 'string', default: 'text' }, policy: { type: 'string' }, 'fail-on': { type: 'string' }
    } });
    const kind = values.format as Format;
    if (command !== 'check' || !positionals.length || !formats.includes(kind)) throw new Error(usage);
    const config = values.policy ? policy(JSON.parse(readFileSync(values.policy, 'utf8'))) : {};
    if (values['fail-on'] !== undefined) config.failOn = policy({ failOn: values['fail-on'] }).failOn;
    const reports = positionals.map(file => analyze(readFileSync(file, 'utf8'), { file, pg: Number(values.pg), policy: config }));
    console.log(format(reports, kind));
    if (reports.some(report => report.failed)) process.exitCode = 1;
  }
} catch (error) {
  console.error('ddlwatch:', String(error).replace(/[\r\n]+/g, ' '));
  process.exitCode = 2;
}
