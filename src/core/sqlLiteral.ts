// src/core/sqlLiteral.ts — the single place a JS value becomes a SQL literal.
//
// Used by grid Save, filter requery, keyset paging, the ctid lookup and the
// SQL export formats. Pure: no DOM, no vscode, no Buffer (the webview bundles
// it too).

/** Dialects whose literal rules are known. Anything else (and `undefined`)
 *  gets the portable form: quotes doubled, nothing else touched. */
export type LiteralDialect =
  | "postgres"
  | "mysql"
  | "mssql"
  | "bigquery"
  | "unknown";

/** `varchar(50)` → `varchar`, `timestamp(6) without time zone` → `timestamp`. */
function baseType(type: string | undefined): string {
  return (type ?? "").trim().toLowerCase().replace(/[\s(].*$/, "");
}

/** True for a column holding raw bytes, whose cells travel as `0x…` text.
 *  `bit` is a byte string on MySQL but a boolean on SQL Server; SQL Server's
 *  `timestamp` is a rowversion, everyone else's is a date. */
export function isBinaryType(
  type: string | undefined,
  dialect: LiteralDialect | undefined,
): boolean {
  const base = baseType(type);
  if (/^(var)?binary$/.test(base) || base === "image") return true;
  if (dialect === "mysql") return base === "bit" || /^(tiny|medium|long)?blob$/.test(base);
  if (dialect === "mssql") return base === "rowversion" || base === "timestamp";
  return false;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (const b of bytes) out += b.toString(16).padStart(2, "0");
  return out;
}

function quoteText(s: string, dialect: LiteralDialect | undefined): string {
  if (dialect === "bigquery") {
    const escaped = s
      .replace(/\\/g, "\\\\")
      .replace(/'/g, "\\'")
      .replace(/\n/g, "\\n")
      .replace(/\r/g, "\\r");
    return `'${escaped}'`;
  }
  const doubled = s.replace(/'/g, "''");
  // MySQL reads `\` as an escape: `\'` would close the literal early and run
  // the rest of the value as SQL. PostgreSQL and SQL Server read it as is.
  // (A server set to NO_BACKSLASH_ESCAPES would store both backslashes.)
  if (dialect === "mysql") return `'${doubled.replace(/\\/g, "\\\\")}'`;
  // Without N, SQL Server turns characters outside its code page into `?`.
  // eslint-disable-next-line no-control-regex
  if (dialect === "mssql" && /[^\x00-\x7f]/.test(s)) return `N'${doubled}'`;
  return `'${doubled}'`;
}

/** Text form of a PostgreSQL array: `{1,NULL,"a\"b"}`. */
function pgArrayText(items: unknown[]): string {
  const parts = items.map((item) => {
    if (item === null || item === undefined) return "NULL";
    if (Array.isArray(item)) return pgArrayText(item);
    const text =
      item instanceof Date
        ? item.toISOString()
        : typeof item === "object"
          ? JSON.stringify(item)
          : String(item);
    return typeof item === "number" || typeof item === "boolean"
      ? text
      : `"${text.replace(/(["\\])/g, "\\$1")}"`;
  });
  return `{${parts.join(",")}}`;
}

/**
 * Serialize one cell value.
 *
 * `type` is the column's declared type when the caller knows it. It settles
 * what the value alone cannot: whether `0x41` is bytes or text, and whether a
 * JS array came from a JSON column or a PostgreSQL array.
 */
export function sqlLiteral(
  v: unknown,
  dialect?: LiteralDialect,
  type?: string,
): string {
  if (v === null || v === undefined) return "NULL";

  // PostgreSQL has `json`/`jsonb`, MySQL `json`. A JSON scalar needs its JSON
  // spelling too: the string x is `'"x"'`. MySQL already hands cells back as
  // parsed values, so the same rule holds there.
  const base = baseType(type);
  const isJson = !/\[\]$/.test(type ?? "") && (base === "json" || base === "jsonb");
  if (isJson && typeof v !== "string") return quoteText(JSON.stringify(v), dialect);

  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "boolean") {
    if (dialect === "mssql") return v ? "1" : "0";
    return v ? "TRUE" : "FALSE";
  }
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return "NULL";
    const iso = v.toISOString();
    // Neither takes the trailing Z on a zone-less column. SQL Server keeps the
    // T: without it the reading depends on the login's language.
    if (dialect === "mysql") return `'${iso.replace("T", " ").replace("Z", "")}'`;
    if (dialect === "mssql") return `'${iso.replace("Z", "")}'`;
    return `'${iso}'`;
  }
  if (v instanceof Uint8Array) return bytesLiteral(bytesToHex(v), dialect);
  if (typeof v === "object") {
    if (Array.isArray(v) && dialect === "postgres") {
      const pgArray =
        /\[\]$/.test(type ?? "") ||
        !v.some((x) => x !== null && typeof x === "object" && !Array.isArray(x));
      if (pgArray) return quoteText(pgArrayText(v), dialect);
    }
    return quoteText(JSON.stringify(v), dialect);
  }
  const s = String(v);
  if (/^0x([0-9a-f]{2})*$/i.test(s) && isBinaryType(type, dialect)) {
    return bytesLiteral(s.slice(2), dialect);
  }
  return quoteText(s, dialect);
}

function bytesLiteral(hex: string, dialect: LiteralDialect | undefined): string {
  if (dialect === "postgres") return `'\\x${hex}'`;
  if (dialect === "mysql" && hex === "") return "''";
  return `0x${hex}`;
}

/** True for a JSON column whose driver hands cells back already parsed. */
export function isParsedJsonType(
  type: string | undefined,
  dialect: LiteralDialect | undefined,
): boolean {
  if (dialect !== "postgres" && dialect !== "mysql") return false;
  return /^jsonb?$/.test((type ?? "").trim().toLowerCase());
}

/**
 * Predicate that finds a column still holding `v`, for a value read from the
 * database. `col` is already quoted. A plain `col=value` is wrong or an error
 * for NULL and for the types that have no `=` (or a lossy one).
 */
export function equalsPredicate(
  col: string,
  v: unknown,
  dialect?: LiteralDialect,
  type?: string,
  op = "=",
): string {
  if (v === null || v === undefined) return `${col} IS NULL`;
  const base = baseType(type);
  if (dialect === "postgres") {
    const isArray = /\[\]$/.test(type ?? "") && !/^jsonb?/.test(base);
    const parsed =
      typeof v === "object" && !(v instanceof Date) && !(v instanceof Uint8Array);
    if (isParsedJsonType(type, dialect) || (parsed && !isArray)) {
      return `to_jsonb(${col}) ${op} ${quoteText(JSON.stringify(v), dialect)}::jsonb`;
    }
    if (/^(json|xml|point|line|lseg|box|path|polygon|circle)$/.test(base) && !isArray) {
      return `${col}::text ${op} ${sqlLiteral(v, dialect, type)}`;
    }
    // `real = 1.1` compares as double precision and never matches.
    if (typeof v === "number" && Number.isFinite(v) && (base === "real" || op !== "=")) {
      return `${col} ${op} '${String(v)}'`;
    }
  }
  if (dialect === "mysql") {
    if (base === "json") {
      return `${col} ${op} CAST(${quoteText(JSON.stringify(v), dialect)} AS JSON)`;
    }
    // Same single-precision trap; the text form is what the grid shows. `+ 0`
    // because MySQL spells large ones 3.4e38 and JavaScript 3.4e+38.
    if (base === "float" && typeof v === "number") return `CONCAT(${col}) + 0 ${op} ${String(v)}`;
  }
  if (dialect === "mssql" && /^(n?text|xml)$/.test(base)) {
    return `CAST(${col} AS nvarchar(max)) ${op} ${sqlLiteral(v, dialect, type)}`;
  }
  const lit = sqlLiteral(v, dialect, type);
  return op === "=" ? `${col}=${lit}` : `${col} ${op} ${lit}`;
}
