// src/core/__tests__/sqlLiteral.test.ts — value → SQL literal, per dialect.
import { describe, expect, it } from "vitest";
import { isBinaryType, sqlLiteral } from "../sqlLiteral";
import { buildSaveStatements } from "../saveStatements";
import { buildFilterWhere } from "../../ui/queryComposer";
import { composeKeysetQuery } from "../../ui/keysetPaging";
import { serializeSqlInserts } from "../../ui/resultsGridModel";

const EVIL = "\\' OR 1=1 -- ";

describe("MySQL literals cannot be escaped with a backslash", () => {
  // Read the way MySQL reads it: `\x` and `''` are escapes.
  function mysqlLiteralEnd(sql: string, open: number): { value: string; end: number } {
    let value = "";
    let i = open + 1;
    for (; i < sql.length; i++) {
      if (sql[i] === "\\") value += sql[++i];
      else if (sql[i] === "'" && sql[i + 1] === "'") value += sql[i++];
      else if (sql[i] === "'") break;
      else value += sql[i];
    }
    return { value, end: i + 1 };
  }
  const only = (sql: string): string => {
    const { value, end } = mysqlLiteralEnd(sql, sql.indexOf("'"));
    expect(sql.slice(end)).toMatch(/^[\s);]*(LIMIT|ORDER|WHERE|$)/);
    return value;
  };

  it("grid Save", () => {
    const r = buildSaveStatements("mysql", "t", ["id"], ["id", "name"],
      [{ rowId: 0, colIndex: 1, value: EVIL }], [[1, "x"]]);
    expect(r.ok && only(r.statements[0]!)).toBe(EVIL);
  });
  it("filter requery, typed and display values", () => {
    expect(only(buildFilterWhere({ name: { values: ["d"], typed: [EVIL] } }, "mysql"))).toBe(EVIL);
    expect(only(buildFilterWhere({ name: { values: [EVIL] } }, "mysql"))).toBe(EVIL);
  });
  it("keyset paging", () => {
    const { sql } = composeKeysetQuery({
      baseSql: "SELECT * FROM t", where: "", terms: [], tiebreakers: ["id"],
      lastKey: [{ column: "id", value: EVIL }], offset: 10, limit: 10, dialect: "mysql",
    });
    const { value } = mysqlLiteralEnd(sql, sql.indexOf("'"));
    expect(value).toBe(EVIL);
  });
  it("SQL export", () => {
    const sql = serializeSqlInserts(["name"], [[EVIL]], {
      includeHeader: false, tableName: "t", pkColumns: [], dialect: "mysql",
    });
    expect(only(sql)).toBe(EVIL);
  });
});

describe("sqlLiteral", () => {
  it("keeps the portable form without a dialect", () => {
    expect([null, 1.5, 7n, true, "a\\b'c", new Date(0), Number.NaN].map((v) => sqlLiteral(v)))
      .toEqual(["NULL", "1.5", "7", "TRUE", "'a\\b''c'", "'1970-01-01T00:00:00.000Z'", "NULL"]);
  });
  it.each([
    ["postgres", "TRUE", "'é\\'", "'1970-01-01T00:00:00.000Z'", "'\\x00ff'"],
    ["mysql", "TRUE", "'é\\\\'", "'1970-01-01 00:00:00.000'", "0x00ff"],
    ["mssql", "1", "N'é\\'", "'1970-01-01T00:00:00.000'", "0x00ff"],
  ] as const)("%s spelling", (d, bool, text, date, bytes) => {
    expect([true, "é\\", new Date(0), new Uint8Array([0, 255])].map((v) => sqlLiteral(v, d)))
      .toEqual([bool, text, date, bytes]);
    expect(sqlLiteral("0x00FF", d, "varbinary(8)").toLowerCase()).toBe(bytes);
    expect(sqlLiteral("0x00ff", d, "varchar(8)")).toBe("'0x00ff'");
  });
  it("BigQuery escapes the quote instead of doubling it", () => {
    expect(sqlLiteral("O'B\\\n", "bigquery")).toBe("'O\\'B\\\\\\n'");
  });
  it("objects and arrays", () => {
    expect(sqlLiteral({ a: "x'y" }, "postgres")).toBe(`'{"a":"x''y"}'`);
    expect(sqlLiteral([1, null, 'a"\\'], "postgres", "text[]")).toBe(`'{1,NULL,"a\\"\\\\"}'`);
    expect(sqlLiteral([[1], [2]], "postgres")).toBe("'{{1},{2}}'");
    expect(sqlLiteral([1, 2], "postgres", "jsonb")).toBe("'[1,2]'");
    expect(sqlLiteral([{ a: 1 }], "postgres")).toBe(`'[{"a":1}]'`);
    expect(sqlLiteral([1, 2], "mysql", "json")).toBe("'[1,2]'");
    expect(sqlLiteral(true, "postgres", "jsonb")).toBe("'true'");
  });
  it("an empty MySQL byte string is not a bare 0x", () => {
    expect(sqlLiteral(new Uint8Array(), "mysql")).toBe("''");
    expect(sqlLiteral(new Uint8Array(), "mssql")).toBe("0x");
  });
  it("knows which types hold bytes", () => {
    expect(isBinaryType("bit", "mysql")).toBe(true);
    expect(isBinaryType("bit", "mssql")).toBe(false);
    expect(isBinaryType("timestamp", "mssql")).toBe(true);
    expect(isBinaryType("timestamp", "mysql")).toBe(false);
  });
});
