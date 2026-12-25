// src/adapters/pgTypeParsers.ts — how PostgreSQL cells become JS values.
//
// The driver's defaults lose information: `date`/`timestamp` become a JS Date
// read in the host's time zone (the grid then shows the previous day east of
// UTC) and cut to milliseconds, `infinity` becomes a number, `numeric[]`
// becomes floats, and interval/point/circle become objects that no longer
// read as SQL. Those types keep the server's own text.
import { types } from "pg";

type TextParser = (text: string) => unknown;

/** The driver's text[] parser: any array whose elements stay as text. */
const TEXT_ARRAY = 1009 as Parameters<typeof types.getTypeParser>[0];
const textArray = (text: string): Array<string | null> =>
  types.getTypeParser(TEXT_ARRAY, "text")(text) as Array<string | null>;
const raw: TextParser = (text) => text;

/** `2024-05-01 17:20:30.123456+07` → `2024-05-01T10:20:30.123456Z`. */
export function pgInstantToIso(text: string): string {
  const m = /^(\d{4})-(\d\d)-(\d\d) (\d\d):(\d\d):(\d\d)(\.\d+)?([+-])(\d\d)(?::(\d\d))?(?::(\d\d))?$/.exec(text);
  if (!m) return text; // infinity, BC and five-digit years keep their text.
  const offset = (Number(m[9]) * 3600 + Number(m[10] ?? 0) * 60 + Number(m[11] ?? 0)) * 1000;
  const wall = new Date(0);
  wall.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  wall.setUTCHours(Number(m[4]), Number(m[5]), Number(m[6]));
  const utc = new Date(wall.getTime() + (m[8] === "+" ? -offset : offset));
  const fraction = (m[7] ?? ".").padEnd(4, "0");
  return utc.toISOString().replace(/\.\d{3}Z$/, `${fraction}Z`);
}

/** NaN and the infinities do not survive the trip to the grid as numbers:
 *  they arrived as null and were shown, saved and exported as NULL. */
const float: TextParser = (text) => (Number.isFinite(Number(text)) ? Number(text) : text);

const mapTree = (v: unknown, f: (s: string) => unknown): unknown =>
  Array.isArray(v) ? v.map((x) => mapTree(x, f)) : typeof v === "string" ? f(v) : v;

/** Keyed by type OID (stable across servers for built-in types). */
const PARSERS: Readonly<Record<number, TextParser>> = {
  700: float, // real
  701: float, // double precision
  1021: (text) => mapTree(textArray(text), float), // real[]
  1022: (text) => mapTree(textArray(text), float), // double precision[]
  1082: raw, // date
  1114: raw, // timestamp
  1186: raw, // interval
  600: raw, // point
  718: raw, // circle
  1184: pgInstantToIso, // timestamptz
  1182: textArray, // date[]
  1115: textArray, // timestamp[]
  1187: textArray, // interval[]
  1017: textArray, // point[]
  1231: textArray, // numeric[]
  1185: (text) => mapTree(textArray(text), pgInstantToIso), // timestamptz[]
  // Through the driver's decoder: the server may send either bytea format.
  17: (text) => `\\x${(types.getTypeParser(17, "text")(text) as unknown as Buffer).toString("hex")}`,
};

export const pgTypeParsers = {
  getTypeParser(oid: number, format?: "text" | "binary"): TextParser {
    const own = format === "binary" ? undefined : PARSERS[oid];
    return own ?? (types.getTypeParser(oid as typeof TEXT_ARRAY, format as "text") as TextParser);
  },
};
