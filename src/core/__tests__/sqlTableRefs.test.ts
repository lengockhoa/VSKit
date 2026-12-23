import { describe, expect, it } from "vitest";
import { resolveTableName, tableContextAt } from "../sqlTableRefs";

/** Context at the `|` marker (end of text when there is none). */
function at(sql: string) {
  const marker = sql.indexOf("|");
  const offset = marker < 0 ? sql.length : marker;
  const context = tableContextAt(sql.replace("|", ""), offset);
  return {
    ...context,
    offset,
    names: context.refs.map((r) => [r.schema, r.table].filter(Boolean).join(".") + (r.alias ? ` ${r.alias}` : "")),
  };
}

describe("tableContextAt — references", () => {
  it.each([
    ["joins and aliases", "SELECT * FROM a x JOIN b AS y ON x.id = y.id LEFT JOIN c ON true", ["a x", "b y", "c"]],
    ["comma lists", "SELECT * FROM a, b y, s.c WHERE d, e", ["a", "b y", "s.c"]],
    ["update and delete", "UPDATE s.t SET a = 1", ["s.t"]],
    ["insert with columns", "INSERT INTO t (a, b) SELECT c FROM u", ["t", "u"]],
    ["subqueries", "SELECT * FROM (SELECT 1 FROM a) q, b", ["a", "b"]],
    ["quoted names", 'SELECT * FROM "My ""T""" m, `x y`, [z]', ['My "T" m', "x y", "z"]],
    ["comments and strings hide tables", "SELECT ' FROM a ' -- FROM b\n/* FROM c */ FROM d", ["d"]],
    ["functions are not tables", "SELECT * FROM generate_series(1, 2) g", []],
    ["unicode names", "SELECT * FROM khách_hàng k", ["khách_hàng k"]],
  ])("%s", (_name, sql, expected) => {
    expect(at(sql).names).toEqual(expected);
  });

  it("only reads the statement around the caret", () => {
    expect(at("SELECT 1 FROM a; SELECT | FROM b; SELECT 1 FROM c").names).toEqual(["b"]);
    expect(at("SELECT ';' FROM a WHERE |").names).toEqual(["a"]);
  });

  it("copes with half-written and empty text", () => {
    for (const sql of ["", ";", "SELECT * FROM", "SELECT * FROM s.", "FROM '", "((", "))", 'FROM "']) {
      expect(() => at(sql)).not.toThrow();
    }
  });
});

describe("tableContextAt — expectsTable", () => {
  it.each([
    ["SELECT * FROM |", true],
    ["SELECT * FROM us|", true],
    ["SELECT * FROM a, |", true],
    ["SELECT * FROM a JOIN |", true],
    ["INSERT INTO |", true],
    ["SELECT |", false],
    ["SELECT * FROM a |", false],
    ["SELECT * FROM a WHERE |", false],
    ["SELECT * FROM a ORDER BY b, |", false],
  ])("%s → %s", (sql, expected) => {
    expect(at(sql).expectsTable).toBe(expected);
  });
});

describe("resolveTableName", () => {
  it("prefers an alias, then the table's own name, then the closest use", () => {
    const { refs, offset } = at("SELECT * FROM a b JOIN b c ON | true");
    expect(resolveTableName(refs, "B", offset)?.table).toBe("a");
    expect(resolveTableName(refs, "a", offset)?.table).toBe("a");
    expect(resolveTableName(refs, "nope", offset)).toBeUndefined();
    const nested = at("SELECT * FROM a t WHERE EXISTS (SELECT 1 FROM b t WHERE t.|)");
    expect(resolveTableName(nested.refs, "t", nested.offset)?.table).toBe("b");
  });
});
