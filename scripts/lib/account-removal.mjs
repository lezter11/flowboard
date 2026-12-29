// Removes a person from Flowboard while keeping the team's work. Their comments, cards and history stay, shown as "Deleted person".
import { limitsFromEnv } from '../../apps/api/src/services/limits.ts';
import { recordActivity } from '../../apps/api/src/adapters/activity.ts';

export class RemovalRefused extends Error {}

/** Preview the affected projects and connections without making changes. */
export async function accountSummary(client, email) {
  const people = (await client.query('SELECT id FROM users WHERE lower(btrim(email)) = lower(btrim($1))', [email])).rows;
  if (people.length !== 1) throw new RemovalRefused(people.length ? 'more than one account uses this address. Ask for help before removing anything.' : 'no account uses this address.');
  const [{ id }] = people;
  const number = async (sql) => Number((await client.query(sql, [id])).rows[0].n);
  return {
    id,
    owned: (await client.query(`SELECT p.id, p.name, p.archived, p.workspace_id, p.version FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      WHERE w.owner_id = $1 AND (to_jsonb(p)->>'is_sample') IS DISTINCT FROM 'true' ORDER BY p.id`, [id])).rows,
    samples: (await client.query(`SELECT p.id, p.name, p.workspace_id FROM projects p
      JOIN workspaces w ON w.id = p.workspace_id
      WHERE w.owner_id = $1 AND (to_jsonb(p)->>'is_sample') = 'true' ORDER BY p.id`, [id])).rows,
    hooks: (await client.query(`SELECT g.id, g.project_id, g.workspace_id, g.version, p.name FROM project_github_connections g
      JOIN projects p ON p.id = g.project_id WHERE g.status = 'active' AND g.secret_set_by = $1
      ORDER BY g.id`, [id])).rows,
    otherHooks: (await client.query(`SELECT g.id, g.project_id, g.version, p.name FROM project_github_connections g
      JOIN projects p ON p.id = g.project_id WHERE g.status = 'active' AND g.created_by = $1 AND g.secret_set_by <> $1
      ORDER BY g.id`, [id])).rows,
    projects: await number(`SELECT count(*) AS n FROM project_memberships WHERE user_id = $1 AND status = 'active'`),
    cards: await number('SELECT count(*) AS n FROM card_assignees WHERE user_id = $1'),
    comments: await number('SELECT count(*) AS n FROM comments WHERE author_id = $1 AND deleted_at IS NULL'),
  };
}

/** Everything or nothing. Safe to run beside normal use: the person is locked first, and signed out in the same step. */
export async function checkOwner(client, {id, owned}, successor, lock = false, limits = limitsFromEnv(process.env)) {
  if (!successor || successor.id === id) throw new RemovalRefused('choose a different owner.');
  const target = await client.query(`SELECT id FROM users WHERE id=$1 AND (to_jsonb(users)->>'suspended_at') IS NULL
    AND lower(btrim(email))=lower(btrim($2)) AND email NOT LIKE 'deleted-%@deleted.invalid'`, [successor.id, successor.email]);
  if (target.rowCount !== 1) throw new RemovalRefused('choose an active new owner.');
  const usage = await client.query(`SELECT count(*)::int AS total, count(*) FILTER(WHERE NOT p.archived)::int AS active
    FROM projects p JOIN workspaces w ON p.workspace_id=w.id
    WHERE w.owner_id=ANY($1) AND (to_jsonb(p)->>'is_sample') IS DISTINCT FROM 'true'`, [[id, successor.id]]);
  if (usage.rows[0].active > limits.ownedProjects || usage.rows[0].total > limits.ownedProjectsTotal) {
    throw new RemovalRefused(`the transfer would exceed the new owner’s project allowance (${limits.ownedProjects} active, ${limits.ownedProjectsTotal} total).`);
  }
  const realOwned = owned.filter((p) => p.is_sample !== true);
  if (!realOwned.length) return;
  const managers = await client.query(`SELECT project_id FROM project_memberships
    WHERE project_id = ANY($1) AND user_id=$2 AND role='manager' AND status='active'
    ORDER BY project_id, user_id ${lock ? 'FOR UPDATE' : ''}`, [realOwned.map(p => p.id), successor.id]);
  if (managers.rowCount !== realOwned.length) throw new RemovalRefused('the new owner must manage every listed project.');
}

export async function removeAccount(client, email, options = {}) {
  // PostgreSQL stops one of two people who wait for each other, for example this and an import being confirmed. Nothing was saved then.
  for (let left = 2; ; left -= 1) {
    try { return await removeOnce(client, email, options); } catch (error) { if (error?.code !== '40P01' || left === 0) throw error; }
  }
}

async function removeOnce(client, email, { suspend = false, successor, preview, env, limits }) {
  const resolvedLimits = limits ?? limitsFromEnv(env ?? process.env);
  const reason = suspend ? 'account_suspended' : 'account_removed';
  await client.query('BEGIN');
  try {
    // First stop anything the person is doing now: quota locks, users, OAuth connections, workspaces, memberships, projects. Then look.
    const { id } = await accountSummary(client, email);
    if (preview && preview.id !== id) throw new RemovalRefused('the account changed. Review it again.');
    const ids = [id];
    if (successor) {
      if (successor.id === id) throw new RemovalRefused('choose a different owner.');
      ids.push(successor.id);
    }
    for (const uid of ids.sort()) {
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`fb:quota:user:${uid}`]);
      await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [uid]);
    }
    // A member may share a sample with another owner who is deleting it.
    // Lock their connections before either path can hold membership rows.
    await client.query('SELECT id FROM mcp_oauth_connections WHERE user_id=$1 ORDER BY id FOR UPDATE', [id]);
    await client.query('SELECT id FROM workspaces WHERE owner_id=$1 ORDER BY id FOR UPDATE', [id]);
    await client.query(`SELECT id FROM project_memberships
      WHERE status='active' AND (user_id=$1 OR ($2::text IS NOT NULL AND user_id=$2
        AND project_id IN (SELECT id FROM projects WHERE workspace_id IN (SELECT id FROM workspaces WHERE owner_id=$1))))
      ORDER BY project_id, user_id FOR UPDATE`, [id, successor?.id ?? null]);
    await client.query('SELECT id FROM projects WHERE workspace_id IN (SELECT id FROM workspaces WHERE owner_id=$1) ORDER BY id FOR UPDATE', [id]);
    await client.query(`SELECT id FROM project_github_connections WHERE status='active'
      AND secret_set_by=$1 ORDER BY id FOR UPDATE`, [id]);
    const latest = await accountSummary(client, email);
    const { owned } = latest;
    if (latest.id !== id || (preview && JSON.stringify(latest) !== JSON.stringify(preview))) {
      throw new RemovalRefused('the account changed. Review it again.');
    }
    if (owned.length && !successor) throw new RemovalRefused(`this person still owns ${owned.length} project${owned.length === 1 ? '' : 's'}: ${owned.map((item) => item.name).join(', ')}.`);
    if (owned.length) {
      await checkOwner(client, latest, successor, true, resolvedLimits);
      await client.query(`UPDATE workspaces SET owner_id=$2,version=version+1,updated_at=NOW()
        WHERE owner_id=$1 AND id=ANY($3)`, [id, successor.id, [...new Set(owned.map(p => p.workspace_id))]]);
      for (const project of owned) {
        await recordActivity(client, {
          workspaceId: project.workspace_id,
          projectId: project.id,
          visibilityScope: 'project',
          actorId: successor.id,
          action: 'project_ownership_transferred',
          safeChanges: { fromOwnerId: id, toOwnerId: successor.id, reason },
        });
      }
    }
    const disconnected = await client.query(`UPDATE project_github_connections SET status='disconnected',secret_salt=NULL,secret_key_id=NULL,
      disconnected_at=NOW(),version=version+1,updated_at=NOW()
      WHERE status='active' AND secret_set_by=$1
      RETURNING id, project_id, workspace_id`, [id]);
    if (disconnected.rowCount !== latest.hooks.length) throw new RemovalRefused('GitHub connections changed. Review the account again.');
    for (const hook of disconnected.rows) {
      await recordActivity(client, {
        workspaceId: hook.workspace_id,
        projectId: hook.project_id,
        visibilityScope: 'project',
        actorId: id,
        action: 'github_disconnected',
        safeChanges: { connectionId: hook.id, reason },
      });
    }
    // Sign out everywhere, and end every access token and connected app.
    for (const table of ['sessions', 'personal_access_tokens', 'mcp_oauth_connections', 'mcp_oauth_authorization_requests']) await client.query(`DELETE FROM ${table} WHERE user_id = $1`, [id]);
    // Ending a membership also clears the person's board access (trigger from migration 0007).
    await client.query(`UPDATE project_memberships SET status = 'removed', version = version + 1, updated_at = NOW() WHERE user_id = $1 AND status = 'active'`, [id]);
    await client.query('DELETE FROM card_assignees WHERE user_id = $1', [id]);
    if (suspend) {
      await client.query(`UPDATE outbox SET status='failed', settled_at=NOW(), payload=jsonb_strip_nulls(jsonb_build_object('invitationId',payload->>'invitationId'))
        WHERE event_type='invitation.created' AND status IN ('pending','processing') AND payload->>'invitationId' IN
        (SELECT id FROM project_invitations WHERE lower(btrim(email))=lower(btrim($1)))`, [email]);
      await client.query('UPDATE users SET suspended_at=COALESCE(suspended_at,NOW()),updated_at=NOW() WHERE id=$1', [id]);
      await client.query(`UPDATE project_invitations SET status='revoked',updated_at=NOW()
        WHERE status='pending' AND lower(btrim(email))=lower(btrim($1))`, [email]);
      await client.query('COMMIT');
      return id;
    }
    // Account removal also runs against databases from before the optional features.
    const features = (await client.query(`SELECT to_regclass('daily_summary') IS NOT NULL AS summary,
      to_regclass('board_requests') IS NOT NULL AS requests,
      EXISTS (SELECT FROM pg_attribute WHERE attrelid='cards'::regclass AND attname='approval' AND NOT attisdropped) AS approvals`)).rows[0];
    if (features.summary) await client.query('DELETE FROM daily_summary WHERE user_id=$1', [id]);
    if (features.approvals) {
      const boards = (await client.query(`SELECT DISTINCT board_id FROM cards
        WHERE approval->>'requesterId'=$1 OR approval->>'approverId'=$1 ORDER BY board_id`, [id])).rows.map(row => row.board_id);
      if (boards.length) {
        await client.query('SELECT id FROM boards WHERE id = ANY($1::text[]) ORDER BY id FOR UPDATE', [boards]);
        const cleared = await client.query(`UPDATE cards SET approval=NULL, version=version+1, updated_at=NOW()
          WHERE id IN (
            SELECT id FROM cards
            WHERE approval->>'requesterId'=$1 OR approval->>'approverId'=$1
            ORDER BY id
            FOR UPDATE
          )
          RETURNING board_id`, [id]);
        const clearedBoards = [...new Set(cleared.rows.map(row => row.board_id))].sort();
        if (clearedBoards.length) {
          await client.query(`UPDATE boards SET snapshot_version=snapshot_version+1, updated_at=NOW()
            WHERE id = ANY($1::text[])`, [clearedBoards]);
        }
      }
    }
    if (features.requests) await client.query('DELETE FROM board_requests WHERE requester=$1', [id]);
    await client.query('DELETE FROM user_guides WHERE user_id = $1', [id]);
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
    await client.query(`UPDATE outbox SET status = 'failed', settled_at = NOW(), payload = jsonb_strip_nulls(jsonb_build_object('invitationId', payload->>'invitationId'))
      WHERE event_type = 'invitation.created' AND status IN ('pending','processing') AND payload->>'invitationId' IN (SELECT id FROM project_invitations WHERE lower(btrim(email)) = lower(btrim($1)))`, [email]);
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
