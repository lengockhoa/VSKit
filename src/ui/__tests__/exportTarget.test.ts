// Which SELECTs may be exported as INSERT/UPDATE, and into which table.
import { describe, expect, it } from "vitest";
import { findExportTarget } from "../exportTarget";

describe("findExportTarget", () => {
  it.each([
    ["SELECT * FROM users", { table: "users" }],
    ["select id, name from Users;", { table: "users" }],
    ['SELECT "Id" FROM "Sales"."Order Lines"', { schema: "Sales", table: "Order Lines" }],
    ["SELECT u.id, u.* FROM app.users AS u WHERE lower(u.name) = 'a; b' ORDER BY 1 LIMIT 5", { schema: "app", table: "users" }],
    ["SELECT id FROM t WHERE id IN (SELECT x FROM a JOIN b ON true)", { table: "t" }],
    ["-- note\nSELECT id /* the key */ FROM t OFFSET 3", { table: "t" }],
    ['SELECT "it""s" FROM t', { table: "t" }],
  ])("PostgreSQL: %s", (sql, expected) => {
    expect(findExportTarget(sql, "postgres")).toEqual(expected);
  });

  it("reads each server's own quoting", () => {
    expect(findExportTarget("SELECT `a` FROM `Db`.`T x`", "mysql")).toEqual({ schema: "Db", table: "T x" });
    expect(findExportTarget("SELECT TOP (10) [a] FROM [dbo].[T]]x]", "mssql")).toEqual({ schema: "dbo", table: "T]x" });
    expect(findExportTarget("SELECT TOP 10 * FROM Users", "mssql")).toEqual({ table: "Users" });
  });

  it.each([
    // The rows are not rows of one table.
    "SELECT * FROM a, b",
    "SELECT * FROM a JOIN b ON a.id = b.id",
    "SELECT * FROM a WHERE true UNION SELECT * FROM b",
    "SELECT * FROM (SELECT * FROM a) x",
    "SELECT DISTINCT name FROM a",
    "SELECT name FROM a GROUP BY name",
    "SELECT * FROM generate_series(1, 3)",
    "SELECT * FROM db.s.t",
    "WITH a AS (SELECT 1) SELECT * FROM a",
    // A value under a name that is not its column.
    "SELECT id AS name FROM a",
    "SELECT id name FROM a",
    "SELECT id + 1 FROM a",
    "SELECT count(*) FROM a",
    "SELECT current_user FROM a",
    "SELECT user FROM a",
    // Cannot be read for sure.
    "SELECT * FROM a WHERE x = 'it\\'s' OR 1 = 1",
    "SELECT * FROM a WHERE x = $$ JOIN $$",
    "SELECT * FROM a WHERE x = 'open",
    "SELECT * FROM a /* open",
    "SELECT * FROM a WHERE (x = 1",
    "SELECT 1; SELECT * FROM a",
    "SELECT * FROM a; DELETE FROM a",
    "DELETE FROM a",
    "",
  ])("refuses: %s", (sql) => {
    expect(findExportTarget(sql, "postgres")).toBeNull();
  });

  it("refuses MySQL text that hides code or a second column", () => {
    for (const sql of ["SELECT * FROM a /*! JOIN b */", 'SELECT "id" FROM a', "SELECT * FROM a # JOIN b", "SELECT * FROM a `x"]) {
      expect(findExportTarget(sql, "mysql"), sql).toBeNull();
    }
  });
});
