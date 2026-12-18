# DDLWatch

> Catch table-locking PostgreSQL migrations before deploy — deterministic lock-mode analysis, safe expand-and-contract rewrites, GitHub Action, CLI, and MCP server.

**Live Browser Calculator & Hosted Team Workspaces:** [https://ddlwatch.borean.dev](https://ddlwatch.borean.dev)

## Features

- **15 PostgreSQL Lock-Safety Rules (`DW001`–`DW015`)** — flags `ACCESS EXCLUSIVE` / `SHARE` locks on `CREATE INDEX`, `DROP INDEX`, `ALTER COLUMN TYPE`, `ADD COLUMN ... DEFAULT` (PG version-aware), `SET NOT NULL`, `ADD CONSTRAINT FOREIGN KEY / UNIQUE`, `VACUUM FULL`, `CLUSTER`, `LOCK TABLE`, and missing `lock_timeout` / `statement_timeout`.
- **Safe Expand-and-Contract Rewrites** — emits copy-pasteable zero-downtime SQL (`CONCURRENTLY`, `NOT VALID` + `VALIDATE CONSTRAINT`, `CHECK ... NOT VALID`).
- **Multiple Output Formats** — `text`, `markdown`, `json`, `sarif`, `github` workflow annotations, and `svg` lock timeline.
- **Zero Dependencies** — pure TypeScript PostgreSQL DDL lexer & analyzer.

## Quick Start (CLI)

```bash
bun run src/cli.ts check migrations/*.sql --pg 16 --format markdown
```

## GitHub Action

```yaml
- uses: borean-dev/ddlwatch@v1
  with:
    files: "migrations/**/*.sql"
    pg: "16"
    fail-on: "high"
```

## Model Context Protocol (MCP) Server

Run over stdio (`ddlwatch mcp` or via the `.mcpb` Desktop Extension in Releases):

- `analyze_pg_migration` — analyzes SQL migration text for lock hazards, blocked queries, and safe rewrites.
- `rewrite_pg_migration` — returns safe zero-downtime expand-and-contract migration steps.

### Glama MCP Directory

[![DDLWatch MCP server](https://glama.ai/mcp/servers/borean-dev/ddlwatch/badges/score.svg)](https://glama.ai/mcp/servers/borean-dev/ddlwatch)

View [DDLWatch on Glama](https://glama.ai/mcp/servers/borean-dev/ddlwatch) to browse available tools, check its quality score, or test the server online with [MCP Inspector](https://glama.ai/mcp/inspector).

## License

MIT — © 2026 [Borea](https://borean.dev)
