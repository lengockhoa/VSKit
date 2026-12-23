// webview/console/sqlLanguage.ts — SQL language definition for the Console's
// Monaco editor.
//
// Monaco ships `sql` (T-SQL only), `pgsql` and `mysql`, but the webview does
// not know which driver is active, so — like webview/sqlHighlight.ts — this is
// one driver-agnostic grammar: '…', "…", `…` and […] quoting, $tag$ bodies,
// line and block comments.
import type * as Monaco from "monaco-editor/editor/editor.api";

export const SQL_LANGUAGE_ID = "VSKit-sql";

/** Highlighted AND offered by completion. */
export const SQL_EDITOR_KEYWORDS: readonly string[] = (
  "ADD ALL ALTER ANALYZE AND ANY ARRAY AS ASC BEGIN BETWEEN BY CASCADE CASE CAST CHECK COLLATE " +
  "COLUMN COMMIT CONCURRENTLY CONFLICT CONSTRAINT CREATE CROSS DATABASE DECLARE DEFAULT DELETE DESC " +
  "DISTINCT DO DROP ELSE ELSIF END EXCEPT EXECUTE EXISTS EXPLAIN FALSE FETCH FILTER FOR FOREIGN FROM " +
  "FULL FUNCTION GRANT GROUP HAVING IF ILIKE IN INDEX INNER INSERT INTERSECT INTERVAL INTO IS JOIN KEY " +
  "LANGUAGE LATERAL LEFT LIKE LIMIT LOOP MATERIALIZED MERGE NATURAL NOT NOTHING NULL NULLS OFFSET ON OR " +
  "ORDER OUTER OVER PARTITION PRIMARY PROCEDURE RECURSIVE REFERENCES RENAME REPLACE RESTRICT RETURN " +
  "RETURNING RETURNS REVOKE RIGHT ROLLBACK ROWS SCHEMA SELECT SEQUENCE SET SIMILAR SOME TABLE TEMPORARY " +
  "THEN TO TOP TRANSACTION TRIGGER TRUE TRUNCATE UNION UNIQUE UPDATE USE USING VACUUM VALUES VIEW WHEN " +
  "WHERE WHILE WINDOW WITH WITHIN"
).split(" ");

const TYPES = (
  "BIGINT BIGSERIAL BINARY BIT BLOB BOOL BOOLEAN BYTEA CHAR CHARACTER CLOB DATE DATETIME DATETIME2 " +
  "DECIMAL DOUBLE ENUM FLOAT INET INT INTEGER JSON JSONB MEDIUMINT MONEY NCHAR NUMERIC NVARCHAR " +
  "PRECISION REAL SERIAL SMALLINT TEXT TIME TIMESTAMP TIMESTAMPTZ TINYINT UNIQUEIDENTIFIER UUID " +
  "VARBINARY VARCHAR VARYING XML"
).split(" ");

/** Coloured as functions only when a `(` follows, so a column called `count`
 *  or `rank` keeps the identifier colour. */
const FUNCTIONS = (
  "ABS AGE ARRAY_AGG AVG CEIL CEILING COALESCE CONCAT CONCAT_WS CONVERT COUNT CURRENT_DATE " +
  "CURRENT_TIMESTAMP DATEADD DATEDIFF DATE_ADD DATE_FORMAT DATE_PART DATE_SUB DATE_TRUNC DENSE_RANK " +
  "EXTRACT FIRST_VALUE FLOOR FORMAT GENERATE_SERIES GEN_RANDOM_UUID GETDATE GREATEST GROUP_CONCAT " +
  "IFNULL ISNULL JSON_AGG JSON_BUILD_OBJECT JSON_EXTRACT JSONB_AGG JSONB_BUILD_OBJECT LAG LAST_VALUE " +
  "LEAD LEAST LENGTH LOWER LTRIM MAX MD5 MIN MOD NEXTVAL NOW NTILE NULLIF POSITION POWER RANDOM RANK " +
  "REGEXP_REPLACE ROUND ROW_NUMBER ROW_TO_JSON RTRIM SPLIT_PART SQRT STRING_AGG SUBSTR SUBSTRING SUM " +
  "TO_CHAR TO_DATE TO_NUMBER TO_TIMESTAMP TO_TSQUERY TO_TSVECTOR TRIM UNNEST UPPER"
).split(" ");

const languageConfiguration: Monaco.languages.LanguageConfiguration = {
  comments: { lineComment: "--", blockComment: ["/*", "*/"] },
  brackets: [["(", ")"], ["[", "]"]],
  wordPattern: /[A-Za-z_\u0080-\uffff][\w$\u0080-\uffff]*|\d+(?:\.\d+)?/,
  autoClosingPairs: [
    { open: "(", close: ")" },
    { open: "[", close: "]" },
    { open: "'", close: "'", notIn: ["string", "comment"] },
    { open: '"', close: '"', notIn: ["string", "comment"] },
    { open: "`", close: "`", notIn: ["string", "comment"] },
  ],
  surroundingPairs: [
    { open: "(", close: ")" },
    { open: "[", close: "]" },
    { open: "'", close: "'" },
    { open: '"', close: '"' },
    { open: "`", close: "`" },
  ],
  folding: { markers: { start: /^\s*--\s*#?region\b/, end: /^\s*--\s*#?endregion\b/ } },
};

const monarch: Monaco.languages.IMonarchLanguage = {
  // Not ".sql": Monaco's built-in themes paint `string.sql` bright red.
  tokenPostfix: ".vskit",
  ignoreCase: true,
  defaultToken: "",
  keywords: SQL_EDITOR_KEYWORDS.map((k) => k.toLowerCase()),
  types: TYPES.map((k) => k.toLowerCase()),
  functions: FUNCTIONS.map((k) => k.toLowerCase()),
  brackets: [
    { open: "(", close: ")", token: "delimiter.parenthesis" },
    { open: "[", close: "]", token: "delimiter.square" },
  ],
  ident: /[a-z_\u0080-\uffff][\w$\u0080-\uffff]*/,
  tokenizer: {
    root: [
      [/\s+/, "white"],
      [/--.*$/, "comment"],
      [/\/\*/, "comment", "@comment"],
      // PL/pgSQL bodies stay highlighted as code; only the $tag$ is marked.
      [/\$(?:[a-z_]\w*)?\$/, "string.delimiter"],
      // In a Monarch regex `@@` is a literal `@`: this is $1, @name, @@name.
      [/\$\d+|@@(?:@@)?[a-z_][\w$]*/, "variable"],
      [/e'/, "string", "@escapeString"],
      [/[bnrx]?'/, "string", "@string"],
      [/"/, "identifier.quoted", "@doubleQuoted"],
      [/`/, "identifier.quoted", "@backtick"],
      [/\[[a-z_][^[\]]*\]/, "identifier.quoted"],
      [/0x[\da-f]+/, "number.hex"],
      [/(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?/, "number"],
      // `t.date` / `u.name`: a word after a dot is always a name. A `[` right
      // after a word is a subscript (`arr[i]`), not a quoted identifier.
      [/(\.)(@ident)(?=\[)/, ["delimiter", { token: "identifier", next: "@subscript" }]],
      [/(\.)(@ident)/, ["delimiter", "identifier"]],
      [/@ident(?=\[)/, {
        cases: {
          "@keywords": { token: "keyword", next: "@subscript" },
          "@types": { token: "type", next: "@subscript" },
          "@default": { token: "identifier", next: "@subscript" },
        },
      }],
      [/@ident(?=\s*\()/, {
        cases: {
          "@keywords": "keyword",
          "@types": "type",
          "@functions": "predefined",
          "@default": "identifier",
        },
      }],
      [/@ident/, { cases: { "@keywords": "keyword", "@types": "type", "@default": "identifier" } }],
      [/[()[\]]/, "@brackets"],
      [/[;,.]/, "delimiter"],
      [/::|[<>=!~%&|^*+\-/?#:@\\{}]/, "operator"],
    ],
    subscript: [[/\[/, "@brackets", "@pop"]],
    comment: [
      [/[^*]+/, "comment"],
      [/\*\//, "comment", "@pop"],
      [/\*/, "comment"],
    ],
    string: [
      [/[^']+/, "string"],
      [/''/, "string"],
      [/'/, "string", "@pop"],
    ],
    escapeString: [
      [/[^'\\]+/, "string"],
      [/\\./, "string.escape"],
      [/\\$/, "string"],
      [/''/, "string"],
      [/'/, "string", "@pop"],
    ],
    doubleQuoted: [
      [/[^"]+/, "identifier.quoted"],
      [/""/, "identifier.quoted"],
      [/"/, "identifier.quoted", "@pop"],
    ],
    backtick: [
      [/[^`]+/, "identifier.quoted"],
      [/``/, "identifier.quoted"],
      [/`/, "identifier.quoted", "@pop"],
    ],
  },
};

export function registerSqlLanguage(monaco: typeof Monaco): void {
  monaco.languages.register({ id: SQL_LANGUAGE_ID, aliases: ["SQL"] });
  monaco.languages.setLanguageConfiguration(SQL_LANGUAGE_ID, languageConfiguration);
  monaco.languages.setMonarchTokensProvider(SQL_LANGUAGE_ID, monarch);
}
