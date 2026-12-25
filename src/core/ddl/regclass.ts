// Quote-aware reader for the relation names PostgreSQL prints
// (`users`, `sales.orders`, `"Sales"."Order.Items"`).

export interface RelationName {
  schema?: string;
  table: string;
}

/** Split on the dots outside quotes and remove the quoting. */
export function parseRelationName(raw: string | null | undefined): RelationName {
  const parts = (raw ?? "").match(/"(?:[^"]|"")*"|[^."]+/g) ?? [];
  const names = parts.map((p) =>
    p.startsWith('"') ? p.slice(1, -1).replace(/""/g, '"') : p,
  );
  const table = names.pop() ?? "";
  const schema = names.pop();
  return schema === undefined ? { table } : { schema, table };
}

/** SQL for the always schema-qualified, quoted name of the relation `oid`. */
export const qualifiedRelationSql = (oid: string): string =>
  `(SELECT quote_ident(rn.nspname) || '.' || quote_ident(rc.relname)
             FROM pg_class rc JOIN pg_namespace rn ON rn.oid = rc.relnamespace
            WHERE rc.oid = ${oid})`;
