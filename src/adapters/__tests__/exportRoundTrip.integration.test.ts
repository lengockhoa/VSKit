// SQL export against real servers: read a table the way the grid does, let the
// host write INSERT and UPDATE statements for it, run them, and require the
// table to be exactly what it was. Run only when VSKIT_IT=1.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const vs = vi.hoisted(() => ({
  handler: undefined as ((m: unknown) => void) | undefined,
  posted: [] as Array<Record<string, any>>,
  copied: undefined as ((text: string) => void) | undefined,
}));
vi.mock("vscode", () => ({
  Uri: { file: (p: string) => ({ fsPath: p }), joinPath: () => ({ fsPath: "" }) },
  ViewColumn: { Beside: 1, Active: 2 },
  window: {
    createWebviewPanel: () => ({
      visible: true,
      reveal: () => undefined,
      onDidDispose: () => ({ dispose: () => undefined }),
      onDidChangeViewState: () => ({ dispose: () => undefined }),
      dispose: () => undefined,
      webview: {
        html: "", options: {}, cspSource: "", asWebviewUri: (u: unknown) => u,
        postMessage: async (m: Record<string, any>) => { vs.posted.push(JSON.parse(JSON.stringify(m))); return true; },
        onDidReceiveMessage: (h: (m: unknown) => void) => { vs.handler = h; return { dispose: () => undefined }; },
      },
    }),
    showErrorMessage: async (m: string) => { throw new Error(m); },
  },
  commands: { executeCommand: async () => undefined },
  workspace: {
    getConfiguration: () => ({ get: () => undefined }),
    onDidChangeConfiguration: () => ({ dispose: () => undefined }),
  },
  env: { clipboard: { writeText: async (t: string) => vs.copied?.(t) } },
}));

import type { ConnectionConfig } from "../../config/types";
import type { QueryRunner } from "../../core/queryRunner";
import { splitStatements } from "../../core/statementParser";
import { ResultsPanel } from "../../ui/resultsPanel";
import { MsSqlAdapter } from "../mssql";
import { MySqlAdapter } from "../mysql";
import { PostgresAdapter } from "../postgres";
import type { DbAdapter } from "../types";

const IT = process.env.VSKIT_IT === "1";
const env = (name: string, fallback: string): string => process.env[`VSKIT_${name}`] ?? fallback;
const config = (driver: "postgres" | "mysql" | "mssql", key: string, port: string, user: string, db: string): ConnectionConfig => ({
  id: driver, name: driver, driver,
  host: env(`${key}_HOST`, "127.0.0.1"),
  port: Number(env(`${key}_PORT`, port)),
  user: env(`${key}_USER`, user),
  database: env(`${key}_DB`, db),
});

// Known limit, so not in the fixtures: drivers hand a JSON `null` back as SQL
// NULL, and JSON objects are written without their original spacing.
const NASTY = String.raw`it's "q" \' OR 1=1 -- \\ ; ${"`"} $$ é 漢 😀`;
const q = (s: string): string => `'${s.replace(/'/g, "''")}'`;
const my = (s: string): string => q(s.replace(/\\/g, "\\\\"));

interface Case {
  make: () => DbAdapter;
  schema: string;
  /** Statements that build table `rt`, key first, `extra` rows included. */
  setup: string[];
  drop: string;
  from: string;
  /** Overwrites every column UPDATE is expected to restore. */
  scramble: string;
  /** The table as the server itself sees it. */
  fingerprint: string;
}

const cases: Record<"postgres" | "mysql" | "mssql", Case> = {
  postgres: {
    make: () => new PostgresAdapter(config("postgres", "PG", "5433", "VSKit", "VSKit"), env("PG_PASS", "VSKitDevPg_2026!")),
    schema: "Rt Schema",
    drop: `DROP SCHEMA IF EXISTS "Rt Schema" CASCADE`,
    setup: [
      `CREATE SCHEMA "Rt Schema"`,
      `CREATE TABLE "Rt Schema"."Rt" (
        "Id" bigint GENERATED ALWAYS AS IDENTITY, k2 timestamp, "order" text, b boolean, n numeric(38,10), r real, d double precision,
        dt date, tm time, ts timestamp, tz timestamptz, iv interval, u uuid, by bytea, js json, jb jsonb,
        fa float8[], ia int[], ta text[], ja jsonb[], p point, x xml, ip inet, up text GENERATED ALWAYS AS (upper("order")) STORED,
        PRIMARY KEY ("Id", k2))`,
      `INSERT INTO "Rt Schema"."Rt" ("Id", k2, "order", b, n, r, d, dt, tm, ts, tz, iv, u, by, js, jb, fa, ia, ta, ja, p, x, ip)
       OVERRIDING SYSTEM VALUE VALUES
       (9223372036854775807, '2024-05-01 10:20:30.123456', ${q(NASTY)}, true, 1234567890123456789012345678.0123456789, 1.1, 0.1,
        '2024-05-01', '10:20:30.123456', '2024-05-01 10:20:30.123456', '2024-05-01 10:20:30.123456+07', '1 year 2 days 03:04:05.6',
        '7b2f3a10-0000-4000-8000-000000000001', '\\x00ff5c27', '{"a":"it''s \\\\ x"}', '["a", 1, null]', '{0.1,NaN,NULL,Infinity}', '{1,NULL,3}', ARRAY['a"b', 'c\\d', NULL, 'it''s'],
        ARRAY['{"a":1}'::jsonb], '(1.5,2)', '<a>it''s</a>', '10.0.0.1/8'),
       (2, 'infinity', 'line1' || chr(10) || 'line2', false, 'NaN', 'NaN', '-Infinity', 'infinity', '24:00', '-infinity', 'infinity', '-1 day',
        NULL, '\\x', '"text"', '"123"', '{}', '{}', '{}', '{}', NULL, NULL, '::1'),
       (3, '2024-01-01', '', NULL, NULL, NULL, NULL, '0044-03-15 BC', NULL, NULL, NULL, NULL, NULL, NULL, 'false', '0', NULL, '{{1,2},{3,4}}', NULL, NULL, NULL, NULL, NULL)`,
    ],
    from: `"Rt Schema"."Rt"`,
    scramble: `UPDATE "Rt Schema"."Rt" SET "order"='zz', b=NULL, n=0, r=0, d=0, dt=NULL, tm=NULL, ts=NULL, tz=NULL, iv=NULL, u=NULL, by=NULL,
      js=NULL, jb=NULL, fa=NULL, ia=NULL, ta=NULL, ja=NULL, p='(9,9)', x=NULL, ip=NULL`,
    fingerprint: `SELECT t::text FROM "Rt Schema"."Rt" t ORDER BY "Id"`,
  },
  mysql: {
    make: () => new MySqlAdapter(config("mysql", "MYSQL", "3307", "VSKit", "VSKit"), env("MYSQL_PASS", "VSKitDevMysql_2026!")),
    schema: "",
    drop: "DROP TABLE IF EXISTS `rt table`",
    setup: [
      "CREATE TABLE `rt table` (id BIGINT UNSIGNED, k2 DATETIME(6), `order` TEXT CHARACTER SET utf8mb4, b TINYINT(1), bt BIT(10), n DECIMAL(38,10), f FLOAT, d DOUBLE," +
        " dt DATE, tm TIME(6), ts DATETIME(6), yr YEAR, bin VARBINARY(20), bl BLOB, js JSON, e ENUM('a','it''s'), up TEXT AS (UPPER(`order`)) STORED," +
        " cr TIMESTAMP(6) DEFAULT CURRENT_TIMESTAMP(6), PRIMARY KEY (id, k2)) CHARACTER SET utf8mb4",
      "INSERT INTO `rt table` (id, k2, `order`, b, bt, n, f, d, dt, tm, ts, yr, bin, bl, js, e, cr) VALUES" +
        ` (18446744073709551615, '2024-05-01 10:20:30.123456', ${my(NASTY)}, 1, b'1000000001', 1234567890123456789012345678.0123456789, 1.1, 0.1,` +
        ` '2024-05-01', '-100:20:30.123456', '2024-05-01 10:20:30.123456', 2024, x'00ff5c27', x'', '{"a": "it''s \\\\\\\\ x"}', 'it''s', '2024-05-01 10:20:30.123456'),` +
        " (2, '2024-01-01', '0x41', 0, b'0', 0, NULL, NULL, NULL, NULL, NULL, NULL, x'30783431', NULL, '\"123\"', NULL, NULL)," +
        " (3, '2024-01-01', 'a\\nb', NULL, NULL, NULL, 3.4e38, 1e-300, NULL, NULL, NULL, NULL, NULL, NULL, 'false', 'a', NULL)",
    ],
    from: "`rt table`",
    scramble:
      "UPDATE `rt table` SET `order`='zz', b=NULL, bt=NULL, n=NULL, f=0, d=0, dt=NULL, tm=NULL, ts=NULL, yr=NULL, bin=NULL, bl=NULL, js=NULL, e=NULL, cr=NULL",
    fingerprint:
      "SELECT CONCAT_WS('|', id, k2, HEX(`order`), IFNULL(b,'~'), IFNULL(HEX(bt),'~'), IFNULL(n,'~'), IFNULL(f,'~'), IFNULL(d,'~'), IFNULL(dt,'~'), IFNULL(tm,'~')," +
      " IFNULL(ts,'~'), IFNULL(yr,'~'), IFNULL(HEX(bin),'~'), IFNULL(HEX(bl),'~'), IFNULL(js,'~'), IFNULL(e,'~'), HEX(up), IFNULL(cr,'~')) AS f FROM `rt table` ORDER BY id",
  },
  mssql: {
    make: () => new MsSqlAdapter(config("mssql", "MSSQL", "1434", "sa", "master"), env("MSSQL_PASS", "VSKitDevSql_2026!")),
    schema: "",
    drop: "IF OBJECT_ID('dbo.[rt table]', 'U') IS NOT NULL DROP TABLE dbo.[rt table]",
    setup: [
      `CREATE TABLE dbo.[rt table] (id INT IDENTITY, k2 DATETIME2, [order] NVARCHAR(MAX), b BIT, big BIGINT, n DECIMAL(12,4), r REAL, d FLOAT,
        dt DATE, tm TIME, ts DATETIME2, od DATETIME, tz DATETIMEOFFSET, u UNIQUEIDENTIFIER, bin VARBINARY(20), x XML, mny MONEY, tx TEXT,
        up AS (LEN([order])), rv ROWVERSION, PRIMARY KEY (id, k2))`,
      `SET IDENTITY_INSERT dbo.[rt table] ON;
       INSERT INTO dbo.[rt table] (id, k2, [order], b, big, n, r, d, dt, tm, ts, od, tz, u, bin, x, mny, tx) VALUES
       (1, '2024-05-01T10:20:30.1234567', N${q(NASTY)}, 1, 9223372036854775807, 12345678.1234, 1.1, 0.1, '2024-05-01', '10:20:30.1234567',
        '2024-05-01T10:20:30.1234567', '2024-05-01T10:20:30.123', '2024-05-01T10:20:30.1234567+00:00', '7B2F3A10-0000-4000-8000-000000000001', 0x00ff5c27, N'<a>it''s</a>', 12.5, 'tx'),
       (2, '2024-01-01', '', 0, -1, NULL, NULL, 1e-300, '0001-01-01', NULL, NULL, NULL, NULL, NULL, 0x, NULL, NULL, NULL);
       SET IDENTITY_INSERT dbo.[rt table] OFF;`,
    ],
    from: "[dbo].[rt table]",
    scramble: `UPDATE dbo.[rt table] SET [order]='zz', b=NULL, big=NULL, n=NULL, r=0, d=0, dt=NULL, tm=NULL, ts=NULL, od=NULL, tz=NULL, u=NULL,
      bin=NULL, x=NULL, mny=NULL, tx=NULL`,
    fingerprint: `SELECT (SELECT id, k2, [order], b, big, n, r, d, dt, tm, ts, od, tz, u, CONVERT(varchar(50), bin, 1) bin,
      CONVERT(nvarchar(max), x) x, mny, CONVERT(varchar(max), tx) tx, up FROM dbo.[rt table] ORDER BY id FOR JSON PATH, INCLUDE_NULL_VALUES) AS f`,
  },
};

async function read(adapter: DbAdapter, sql: string): Promise<{ columns: string[]; rows: unknown[][] }> {
  const { results, batched } = await adapter.runQuery(sql);
  if (!batched) return results[0]!;
  const rows: unknown[][] = [];
  for (let page = await batched.fetchBatch(); page; page = await batched.fetchBatch()) rows.push(...page);
  await batched.close();
  return { columns: batched.columns, rows };
}

describe.skipIf(!IT).each(["postgres", "mysql", "mssql"] as const)("SQL export round trip — %s", (driver) => {
  const c = cases[driver];
  let adapter: DbAdapter;
  let before: unknown;

  const dropAll = () => adapter.runQuery(c.drop);
  const fingerprint = async () => (await read(adapter, c.fingerprint)).rows;
  /** Paste into a console and run all: one statement at a time. */
  const run = async (script: string) => {
    for (const s of splitStatements(script, driver)) await adapter.runQuery(s.text);
  };

  async function exportAs(format: string, sql: string, hidden: string[] = []): Promise<string> {
    const { columns, rows } = await read(adapter, sql);
    const panel = new ResultsPanel({
      runner: { cancel: async () => undefined } as unknown as QueryRunner,
      saveContext: {
        getDriver: () => driver,
        listPkColumns: async () => [],
        getOrigin: () => ({ connectionId: driver, driver }),
        describeTable: (table, schema) => adapter.listColumns(table, schema),
      },
    });
    vs.posted.length = 0;
    panel.render([{ index: 0, sql, status: "done", durationMs: 0, result: { columns, rows, rowCount: rows.length, durationMs: 0 } }], "h");
    const shown = vs.posted.filter((m) => m.type === "state").at(-1)!.results[0].result;
    return new Promise<string>((resolve) => {
      vs.copied = resolve;
      vs.handler!({
        type: "exportRows", to: "clipboard", index: 0, format, columns: shown.columns, rows: shown.rows,
        hiddenIndices: hidden.map((h) => shown.columns.indexOf(h)),
      });
    });
  }

  beforeAll(async () => {
    adapter = c.make();
    await adapter.connect();
    await dropAll();
    for (const s of c.setup) await adapter.runQuery(s);
    before = await fingerprint();
  });
  afterAll(async () => {
    await dropAll().catch(() => undefined);
    await adapter.close();
  });

  it.each(["sql-inserts", "sql-inserts-multirow"])("%s rebuilds the rows", async (format) => {
    const script = await exportAs(format, `SELECT * FROM ${c.from}`);
    await adapter.runQuery(`DELETE FROM ${c.from}`);
    await run(script);
    expect(await fingerprint()).toEqual(before);
  });

  it("sql-updates restores every overwritten cell", async () => {
    const script = await exportAs("sql-updates", `SELECT * FROM ${c.from}`);
    await adapter.runQuery(c.scramble);
    expect(await fingerprint()).not.toEqual(before);
    await run(script);
    expect(await fingerprint()).toEqual(before);
  });

  it("a hidden key still addresses the row", async () => {
    const key = driver === "postgres" ? "Id" : "id";
    const script = await exportAs("sql-updates", `SELECT * FROM ${c.from}`, [key]);
    await adapter.runQuery(c.scramble);
    await run(script);
    expect(await fingerprint()).toEqual(before);
  });

  it("sql-where finds exactly the rows it describes", async () => {
    const one = await exportAs("sql-where", `SELECT * FROM ${c.from}`);
    const { rows } = await read(adapter, `SELECT 1 AS hit FROM ${c.from} ${one}`);
    expect(rows).toHaveLength((await read(adapter, `SELECT 1 AS n FROM ${c.from}`)).rows.length);
  });
});
