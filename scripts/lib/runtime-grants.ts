import pg from 'pg';

const columnUpdates = new Map([['mcp_oauth_connection_projects', 'added_at']]);

export async function unusableTables(db: pg.Pool | pg.ClientBase, schema: string, role: string) {
  const result = await db.query<{name: string}>(`
    SELECT c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN jsonb_each_text($3::jsonb) limited ON limited.key=c.relname
    WHERE n.nspname=$2 AND c.relkind='r' AND c.relname <> 'schema_migrations'
      AND NOT (has_table_privilege($1,c.oid,'SELECT') AND has_table_privilege($1,c.oid,'INSERT')
        AND has_table_privilege($1,c.oid,'DELETE') AND CASE WHEN limited.key IS NULL
          THEN has_table_privilege($1,c.oid,'UPDATE')
          ELSE has_column_privilege($1,c.oid,limited.value,'UPDATE')
            AND NOT has_table_privilege($1,c.oid,'UPDATE') END)
    ORDER BY 1`, [role, schema, Object.fromEntries(columnUpdates)]);
  return result.rows.map(row => row.name);
}

export async function grantRuntime(db: pg.Pool | pg.ClientBase, schema: string, name: string, role: string) {
  const target = `ON TABLE ${pg.escapeIdentifier(schema)}.${pg.escapeIdentifier(name)}`;
  const login = pg.escapeIdentifier(role);
  const column = columnUpdates.get(name);
  if (column) await db.query(`REVOKE UPDATE ${target} FROM ${login}`);
  const update = column ? `UPDATE (${pg.escapeIdentifier(column)})` : 'UPDATE';
  await db.query(`GRANT SELECT, INSERT, DELETE, ${update} ${target} TO ${login}`);
}
