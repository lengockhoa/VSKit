// How driver values become the text the grid shows, saves and exports.
import { describe, expect, it } from "vitest";
import { MsSqlAdapter } from "../mssql";
import { pgInstantToIso, pgTypeParsers } from "../pgTypeParsers";

describe("PostgreSQL cells", () => {
  const parse = (oid: number, text: string) => pgTypeParsers.getTypeParser(oid, "text")(text);

  it.each([
    [1082, "2024-05-01", "2024-05-01"],
    [1114, "2024-05-01 10:20:30.123456", "2024-05-01 10:20:30.123456"],
    [1184, "2024-05-01 17:20:30.123456+07", "2024-05-01T10:20:30.123456Z"],
    [1186, "1 day 02:00:00", "1 day 02:00:00"],
    [17, "\\x00ff", "\\x00ff"],
    [701, "1.5", 1.5],
    [701, "NaN", "NaN"],
    [700, "-Infinity", "-Infinity"],
    [1022, "{0.1,NaN,NULL}", [0.1, "NaN", null]],
    [1231, "{0.10,NULL}", ["0.10", null]],
    [23, "7", 7], // everything else keeps the driver's parser
  ])("type %i: %s", (oid, text, expected) => {
    expect(parse(oid, text)).toEqual(expected);
  });

  it.each([
    ["0099-01-01 00:00:00+00", "0099-01-01T00:00:00.000Z"],
    ["2024-01-01 00:00:00-03:30", "2024-01-01T03:30:00.000Z"],
    ["infinity", "infinity"],
    ["0044-03-15 00:00:00+00 BC", "0044-03-15 00:00:00+00 BC"],
  ])("instant %s", (text, iso) => expect(pgInstantToIso(text)).toBe(iso));
});

describe("SQL Server dates", () => {
  const adapter = new MsSqlAdapter(
    { id: "x", name: "x", driver: "mssql", host: "h", port: 1, user: "u", database: "d" }, "p");
  const show = (type: string, iso: string, scale?: number, nanosecondsDelta = 0) =>
    (adapter as unknown as { unwrapValue(e: unknown, c: unknown): unknown }).unwrapValue(
      { value: Object.assign(new Date(iso), { nanosecondsDelta }) }, { colName: "c", type: { name: type }, scale });

  it.each([
    ["Date", "2024-05-01T00:00:00Z", undefined, 0, "2024-05-01"],
    ["Time", "1970-01-01T10:20:30.123Z", 7, 0.0004567, "10:20:30.1234567"],
    ["Time", "1970-01-01T10:20:30Z", 0, 0, "10:20:30"],
    ["DateTime2", "2024-05-01T10:20:30.123Z", 7, 0.0004567, "2024-05-01T10:20:30.1234567"],
    ["DateTimeN", "2024-05-01T10:20:30.123Z", undefined, 0, "2024-05-01T10:20:30.123"],
    ["DateTimeOffset", "2024-05-01T10:20:30.500Z", 1, 0, "2024-05-01T10:20:30.5Z"],
  ])("%s", (type, iso, scale, delta, expected) => {
    expect(show(type, iso, scale, delta)).toBe(expected);
  });
});
