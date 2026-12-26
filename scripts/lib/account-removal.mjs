// Removes a person from Flowboard while keeping the team's work. Their comments, cards and history stay, shown as "Deleted person".
export class RemovalRefused extends Error {}

/** What removing this person would touch. Reads only. `owned` must be empty before anything can be removed. */
export async function accountSummary(client, email) {
  const people = (await client.query('SELECT id FROM users WHERE lower(btrim(email)) = lower(btrim($1))', [email])).rows;
  if (people.length !== 1) throw new RemovalRefused(people.length ? 'more than one account uses this address. Ask for help before removing anything.' : 'no account uses this address.');
  const [{ id }] = people;
  const number = async (sql) => Number((await client.query(sql, [id])).rows[0].n);
  return {
    id,
    owned: (await client.query(`SELECT p.name, p.archived FROM projects p JOIN workspaces w ON w.id = p.workspace_id WHERE w.owner_id = $1 ORDER BY 1`, [id])).rows,
    projects: await number(`SELECT count(*) AS n FROM project_memberships WHERE user_id = $1 AND status = 'active'`),
    cards: await number('SELECT count(*) AS n FROM card_assignees WHERE user_id = $1'),
    comments: await number('SELECT count(*) AS n FROM comments WHERE author_id = $1 AND deleted_at IS NULL'),
  };
}

/** Everything or nothing. Safe to run beside normal use: the person is locked first, and signed out in the same step. */
export async function removeAccount(client, email) {
  // PostgreSQL stops one of two people who wait for each other, for example this and an import being confirmed. Nothing was saved then.
  for (let left = 2; ; left -= 1) {
    try { return await removeOnce(client, email); } catch (error) { if (error?.code !== '40P01' || left === 0) throw error; }
  }
}

async function removeOnce(client, email) {
  await client.query('BEGIN');
  try {
    // First stop anything the person is doing now: the lock that creating a project takes, then the person's row (same order as the app). Then look.
    const { id } = await accountSummary(client, email);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fb:quota:user:${id}`]);
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [id]);
    const { owned } = await accountSummary(client, email);
    if (owned.length) throw new RemovalRefused(`this person still owns ${owned.length} project${owned.length === 1 ? '' : 's'}: ${owned.map((item) => item.name).join(', ')}.`);
    // Sign out everywhere, and end every access token and connected app.
    for (const table of ['sessions', 'personal_access_tokens', 'mcp_oauth_connections', 'mcp_oauth_authorization_requests', 'user_guides']) await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [id]);
    // Ending a membership also clears the person's board access (trigger from migration 0007).
    await client.query(`UPDATE project_memberships SET status = 'removed', version = version + 1, updated_at = NOW() WHERE user_id = $1 AND status = 'active'`, [id]);
    await client.query('DELETE FROM card_assignees WHERE user_id = $1', [id]);
    await client.query('DELETE FROM notifications WHERE user_id = $1', [id]);
    // "Mei Lin mentioned you on a card" sits in colleagues' inboxes. Alerts from before 0023 have no comment id, so those go by the name.
    await client.query(`UPDATE notifications SET title = 'Deleted person mentioned you on a card' WHERE type = 'mention' AND title LIKE '%mentioned you on a card'
      AND comment_id IN (SELECT id FROM comments WHERE author_id = $1)`, [id]);
    await client.query(`UPDATE notifications SET title = 'Someone mentioned you on a card' WHERE type = 'mention' AND comment_id IS NULL
      AND title = (SELECT display_name FROM users WHERE id = $1) || ' mentioned you on a card'
      AND project_id IN (SELECT project_id FROM project_memberships WHERE user_id = $1 UNION SELECT project_id FROM comments WHERE author_id = $1)`, [id]);
    await client.query('DELETE FROM idempotency_receipts WHERE actor_id = $1', [id]);
    // Imported rows keep the addresses from the Excel file for a short while. Do now what the clean-up job would do later:
    // an open preview ends ("upload the file again"), a finished import keeps its counts and card links.
    const imports = (await client.query(`SELECT id FROM card_imports WHERE id IN (SELECT import_id FROM card_import_rows
      WHERE lower(btrim($1)) = ANY(SELECT lower(btrim(e)) FROM unnest(assignee_emails) e) OR position(lower(btrim($1)) IN lower(errors::text)) > 0 OR $2 = ANY(assignee_ids)) ORDER BY id FOR UPDATE`, [email, id])).rows.map((row) => row.id);
    await client.query(`UPDATE card_import_rows SET title = '', description = NULL, assignee_emails = NULL, assignee_ids = NULL, status = NULL, source_status = NULL,
      target_column_id = NULL, priority = NULL, due_date = NULL, errors = NULL, row_hash = NULL, external_id = '' WHERE import_id = ANY($1)`, [imports]);
    await client.query(`UPDATE card_imports SET state = CASE WHEN state IN ('uploaded','validating','ready','invalid') THEN 'expired' ELSE state END,
      preview_digest = NULL, content_cleaned_at = NOW(), cleanup_after = NULL, updated_at = NOW() WHERE id = ANY($1)`, [imports]);
    const former = `deleted-${id.replace(/[^a-z0-9]/gi, '').slice(-32).toLowerCase()}@deleted.invalid`;
    // An invitation email that is still waiting holds the address and the link. It is dropped, not sent.
    await client.query(`UPDATE outbox SET status = 'failed', settled_at = NOW(), payload = jsonb_build_object('invitationId', payload->>'invitationId')
      WHERE event_type = 'invitation.created' AND payload->>'invitationId' IN (SELECT id FROM project_invitations WHERE lower(btrim(email)) = lower(btrim($1)))`, [email]);
    // Invitation emails still waiting to be sent carry the name of whoever sent or re-sent them. Without it they say "A Flowboard member".
    await client.query(`UPDATE outbox SET payload = jsonb_set(payload, '{inviterName}', '""') WHERE event_type = 'invitation.created' AND payload ? 'inviterName'
      AND (payload->>'invitationId' IN (SELECT id FROM project_invitations WHERE invited_by = $1) OR payload->>'inviterName' = (SELECT display_name FROM users WHERE id = $1))`, [id]);
    await client.query(`UPDATE project_invitations SET status = CASE WHEN status = 'pending' THEN 'revoked' ELSE status END, email = $2, updated_at = NOW() WHERE lower(btrim(email)) = lower(btrim($1))`, [email, former]);
    await client.query(`UPDATE users SET email = $2, display_name = 'Deleted person', first_name = NULL, last_name = NULL, name_confirmed_at = NOW(), avatar_url = NULL,
      google_issuer = NULL, google_subject = NULL, google_email_conflict = FALSE, updated_at = NOW() WHERE id = $1`, [id, former]);
    await client.query('COMMIT');
    return id;
  } catch (error) { await client.query('ROLLBACK').catch(() => {}); throw error; }
}
