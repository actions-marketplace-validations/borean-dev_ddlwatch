import { describe, expect, test } from 'bun:test';
import { statements } from '../src/engine/lexer.ts';
import { analyze } from '../src/engine/index.ts';
import { format } from '../src/engine/export.ts';
import { timelineSvg } from '../src/engine/timeline.ts';
import { rules } from '../src/engine/rules.ts';
const demo = `BEGIN;
CREATE INDEX orders_status_idx ON orders (status);
ALTER TABLE orders ALTER COLUMN total TYPE bigint;
ALTER TABLE orders ADD COLUMN token uuid
  NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE orders ALTER COLUMN email SET NOT NULL;
COMMIT;

CREATE INDEX CONCURRENTLY orders_created_idx
  ON orders (created_at);`;

const ids = (sql: string) => analyze(sql).findings.map(f => f.id);
test('nested comments, strings, escapes, quoted identifiers and dollar bodies are opaque', () => {
  const input = `-- DROP TABLE x;
/* outer ; /* DROP TABLE t; */ end */
DO $$ BEGIN DROP TABLE x; END $$;
CREATE FUNCTION f() RETURNS void AS $body$ BEGIN /* ; */ DROP TABLE x; END $body$ LANGUAGE plpgsql;
SELECT 'a;''b', E'it\\'s; DROP TABLE x;';
CREATE UNIQUE INDEX "ix;" ON "Order"."ta"";ble" ("col;");`;
  expect([...statements(input)]).toHaveLength(4);
  const r = analyze(input);
  expect(r.timeline).toMatchObject([{ table: '"Order"."ta"";ble"', line: 6, mode: 'SHARE' }]);
  expect(r.findings.map(f => f.id)).toEqual(['DW001','DW009']);
  expect(r.rewrite).toContain('CREATE UNIQUE INDEX CONCURRENTLY "ix;" ON "Order"."ta"";ble" ("col;");');
  for (const sql of ['/* missing', 'SELECT $x$;', "SELECT 'x", 'SELECT "x', 'CREATE INDEX i ON t (x;']) expect(() => analyze(sql)).toThrow(SyntaxError);
});

describe('lock rules and replacements', () => {
  const cases = [
    ['DW001','CREATE INDEX IF NOT EXISTS i ON public.t (x)','SHARE','CREATE INDEX CONCURRENTLY IF NOT EXISTS i ON public.t (x);'],
    ['DW002','DROP INDEX IF EXISTS public.i','ACCESS EXCLUSIVE','DROP INDEX CONCURRENTLY IF EXISTS public.i;'],
    ['DW003','BEGIN; CREATE INDEX CONCURRENTLY i ON t(x); END','SHARE UPDATE EXCLUSIVE','Autocommit only'],
    ['DW004','ALTER TABLE t ALTER COLUMN x TYPE bigint USING x::bigint','ACCESS EXCLUSIVE',' = x::bigint'],
    ['DW005','ALTER TABLE t ADD COLUMN id uuid DEFAULT gen_random_uuid() NOT NULL','ACCESS EXCLUSIVE','ALTER COLUMN id SET DEFAULT gen_random_uuid();'],
    ['DW006','ALTER TABLE t ALTER x SET NOT NULL','ACCESS EXCLUSIVE','CHECK (x IS NOT NULL) NOT VALID;'],
    ['DW007','ALTER TABLE t ADD CONSTRAINT fk FOREIGN KEY (x) REFERENCES y(id)','SHARE ROW EXCLUSIVE','REFERENCES y(id) NOT VALID;'],
    ['DW008','ALTER TABLE t ADD CONSTRAINT un UNIQUE (x,y)','ACCESS EXCLUSIVE','UNIQUE USING INDEX'],
    ['DW009','ALTER TABLE t ADD COLUMN foo text','ACCESS EXCLUSIVE',"SET lock_timeout = '2s';"],
    ['DW010','VACUUM (FULL, ANALYZE) public.t','ACCESS EXCLUSIVE','VACUUM (ANALYZE) public.t;'],
    ['DW011','CLUSTER t USING i','ACCESS EXCLUSIVE','maintenance'],
    ['DW012','LOCK TABLE t IN EXCLUSIVE MODE','EXCLUSIVE','MODE NOWAIT;'],
    ['DW013','DROP TABLE IF EXISTS t','ACCESS EXCLUSIVE','Verify backups'],
    ['DW014','TRUNCATE TABLE t','ACCESS EXCLUSIVE','Verify backups'],
    ['DW015','ALTER TABLE t ADD CONSTRAINT c CHECK (x>1)','ACCESS EXCLUSIVE','VALIDATE CONSTRAINT c;'],
    ['DW018','ALTER TABLE t ADD name text NOT NULL','ACCESS EXCLUSIVE','business value'],
    ['DW020','ALTER TABLE t DROP COLUMN name','ACCESS EXCLUSIVE','archive']
  ];
  for (const [id,sql,mode,plan] of cases) test(id + ' ' + sql, () => {
    const r = analyze(sql), f = r.findings.find(f => f.id === id)!;
    expect(f.mode).toBe(mode);
    expect(f.blocked).toEqual(mode === 'ACCESS EXCLUSIVE' ? ['SELECT','INSERT','UPDATE','DELETE'] : mode === 'SHARE UPDATE EXCLUSIVE' ? [] : ['INSERT','UPDATE','DELETE']);
    expect(f.rewrite).toContain(plan);
    expect(r.rewrite).toContain(plan);
  });
  test('no weak defaults, non-exclusive locks or safe constraints flagged', () => {
    expect(ids(`SET lock_timeout = 2000;
      ALTER TABLE orders ADD COLUMN n integer DEFAULT 42 NOT NULL;
      ALTER TABLE orders ADD COLUMN ts timestamptz NOT NULL DEFAULT now();
      ALTER TABLE orders ADD CONSTRAINT fk FOREIGN KEY (x) REFERENCES y(id) NOT VALID;
      ALTER TABLE orders ADD CONSTRAINT u UNIQUE USING INDEX u_idx;
      ALTER TABLE orders ADD CONSTRAINT p PRIMARY KEY USING INDEX pk_idx;
      CREATE INDEX CONCURRENTLY i ON orders(n); DROP INDEX CONCURRENTLY i;
      LOCK orders IN SHARE UPDATE EXCLUSIVE MODE; VACUUM (FULL FALSE) orders;`)).toEqual([]);
    expect(ids('START TRANSACTION; DROP INDEX CONCURRENTLY x; ROLLBACK')).toContain('DW003');
    expect(ids('BEGIN; COMMIT; CREATE INDEX CONCURRENTLY i ON t(x)')).not.toContain('DW003');
  });
  test('constraints are tracked by relation, name, validation, transaction and column', () => {
    const proof = 'ALTER TABLE t ADD CONSTRAINT c CHECK (x IS NOT NULL) NOT VALID;', validate = 'ALTER TABLE t VALIDATE CONSTRAINT c;', enforce = 'ALTER TABLE t ALTER x SET NOT NULL;';
    expect(ids(proof + validate + enforce)).not.toContain('DW006');
    for (const before of [proof, validate, proof + 'ALTER TABLE u VALIDATE CONSTRAINT c;', proof + validate + 'ALTER TABLE t DROP CONSTRAINT c;', proof + 'BEGIN;' + validate + 'ROLLBACK;', proof.replace('(x','(y') + validate]) expect(ids(before + enforce)).toContain('DW006');
    expect(ids(analyze(enforce).rewrite)).toEqual([]);
  });
  test('transaction scope, rollback, disabled timeouts, reset, transaction-end axis', () => {
    const r = analyze(`SET LOCAL lock_timeout='3s'; TRUNCATE t;
      SET lock_timeout TO '2s'; BEGIN; SET LOCAL lock_timeout='100ms'; SET LOCAL statement_timeout='1min'; DROP TABLE t; COMMIT;
      BEGIN; SET lock_timeout='0'; TRUNCATE t; ROLLBACK; TRUNCATE t; RESET lock_timeout; TRUNCATE t;`);
    expect(r.timeline.map(l => l.lockTimeout)).toEqual([null,'100ms',null,'2s',null]);
    expect(r.timeline[1]).toMatchObject({ statementTimeout:'1min', transaction:true, start:7, end:8 });
    expect(r.timeline[2].statementTimeout).toBeNull();
    expect(r.findings.filter(f => f.id === 'DW009')).toHaveLength(3);
  });
  test('14–17 capability gates', () => {
    for (const pg of [14,15,16,17]) {
      const r = analyze('SET transaction_timeout = 5000; CREATE UNIQUE INDEX CONCURRENTLY i ON t (x) NULLS NOT DISTINCT;', { pg });
      expect(r.findings.filter(f => f.id === 'DW016')).toHaveLength(pg === 14 ? 2 : pg === 17 ? 0 : 1);
    }
    expect(() => analyze('', { pg: 13 })).toThrow();
  });
  test('multiple subcommands use strongest lock and foreign keys include both tables', () => {
    const r = analyze('ALTER TABLE t ADD FOREIGN KEY (x) REFERENCES y(id), ADD COLUMN z numeric(12,2) DEFAULT random();');
    expect(r.timeline.map(l => [l.table,l.mode])).toEqual([['t','ACCESS EXCLUSIVE'],['y','SHARE ROW EXCLUSIVE'],['t','ACCESS EXCLUSIVE']]);
    expect(r.rewrite).toContain('ADD COLUMN z numeric(12,2);');
    expect(r.rewrite).toContain('FOR UPDATE SKIP LOCKED');
  });
  test('primary keys prove non-null before attaching unique index; demo phases lint clean', () => {
    const plan = analyze('ALTER TABLE t ADD CONSTRAINT pk PRIMARY KEY (x,y);').rewrite;
    expect(plan).toContain('ALTER COLUMN y SET NOT NULL');
    expect(plan).toContain('CREATE UNIQUE INDEX CONCURRENTLY');
    expect(plan).toContain('PRIMARY KEY USING INDEX');
    expect(ids(plan)).toEqual([]);
    const r = analyze(demo);
    expect(r).toEqual(analyze(demo));
    expect(r.timeline.map(l => l.end)).toEqual([6,6,6,6,7]);
    expect(r.rewrite).toContain('RENAME COLUMN total TO');
    expect(ids(r.rewrite)).toEqual([]);
  });
  test('policy overrides, protected tables and waiver expiry', () => {
    const policy = { protectedTables:['orders'], tables:{ 'public.orders':{ DW001:'off' as const } }, requireStatementTimeout:true };
    const sql = "SET lock_timeout='1s'; CREATE INDEX i ON public.orders(id);";
    const waivers = [{ rule:'DW017' as const, table:'orders', reason:'reviewed', expiresAt:'2026-01-01T00:00:00Z' }];
    const r = analyze(sql, { policy, waivers, now: 0 });
    expect(r.findings.map(f => f.id)).toEqual(['DW019','DW017']);
    expect(r.failed).toBe(false);
    expect(analyze(sql, { policy, waivers, now: Date.parse(waivers[0].expiresAt) }).failed).toBe(true);
  });
});

test('SARIF, annotation escaping, Markdown, SVG and JSON preserve source locations safely', () => {
  const r = analyze('-- header\nDROP TABLE "</pre><script>";', { file:'a,b:1%\n::error.sql' });
  const sarif = JSON.parse(format([r], 'sarif'));
  expect(sarif.version).toBe('2.1.0');
  expect(sarif.runs[0].tool.driver.rules).toHaveLength(Object.keys(rules).length);
  expect(sarif.runs[0].results[0].locations[0].physicalLocation.region.startLine).toBe(2);
  expect(format([r], 'github')).toContain('::error file=a%2Cb%3A1%25%0A%3A%3Aerror.sql,line=2,title=DW013::');
  expect(format([r], 'markdown')).not.toContain('<script>');
  expect(timelineSvg(r)).not.toContain('<script>');
  expect(timelineSvg(r)).toContain('ACCESS EXCLUSIVE');
  expect(JSON.parse(format([r], 'json'))).toEqual([r]);
});
