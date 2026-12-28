import test from 'node:test';
import assert from 'node:assert/strict';
import { lifecycleFixture } from './support/lifecycle-fixture.ts';
import { createDevUserAndSession } from '../src/adapters/session.ts';
import { createPersonalAccessToken } from '../src/adapters/tokens.ts';
import { preference, sendSummaries, summaryCap } from '../src/adapters/daily-summary.ts';
import type { Mailer, MailMessage } from '../src/services/mailer.ts';

test('concurrent morning jobs share the cap and a used link cannot cancel a new subscription', async t => {
  const {pool,actors,app} = await lifecycleFixture(t, false, true);
  const messages: MailMessage[] = [];
  const mailer: Mailer = {
    appOrigin:'https://example.org',
    async send(message) {
      messages.push(message);
      return {status:'sent',providerMessageId:'fake'};
    },
  };
  const zone = (await pool.query(`SELECT name FROM pg_timezone_names
    WHERE extract(hour FROM now() AT TIME ZONE name)=9 LIMIT 1`)).rows[0].name;
  await pool.query("UPDATE cards SET due_date=(now() AT TIME ZONE $1)::date WHERE id='card'",[zone]);
  for (const name of ['owner','member']) {
    const id = actors[name]!.user.id;
    assert.equal((await preference(pool,id)).enabled,false);
    await pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
      SELECT id,$1,workspace_id,project_id,now() FROM cards WHERE id='card'`,[id]);
    await preference(pool,id,zone);
  }
  const run = (cap:number)=>sendSummaries(pool,mailer,cap);
  await Promise.all([run(1),run(1)]);
  assert.equal(messages.length,1);
  await Promise.all([run(2),run(2)]);
  assert.equal(messages.length,2);
  assert.equal(new Set(messages.map(m=>m.to)).size,2);
  const message = messages[0]!;
  assert.match(message.text,/Due today: 1/);
  const link = message.text.match(/https:\/\/\S+unsubscribe\?key=\S+/)![0];
  const id = (await pool.query('SELECT id FROM users WHERE email=$1',[message.to])).rows[0].id;
  assert.equal((await app.request(link)).status,200);
  const stored = (await pool.query('SELECT unsubscribe_key FROM daily_summary WHERE user_id=$1',[id])).rows[0].unsubscribe_key;
  assert.match(stored,/^[0-9a-f]{64}$/);
  assert.ok(!link.includes(stored));
  assert.equal((await preference(pool,id)).enabled,true);
  assert.equal(message.unsubscribeUrl,link);
  const post = () => app.request(link,{method:'POST',headers:{
    origin:'https://mail.example.org',cookie:'flowboard_session=incidental',
    'content-type':'application/x-www-form-urlencoded',
  },body:'List-Unsubscribe=One-Click'});
  assert.equal((await post()).status,200);
  assert.equal((await preference(pool,id)).enabled,false);
  await preference(pool,id,zone);
  await post();
  assert.equal((await preference(pool,id)).enabled,true);
  await run(10);
  assert.equal(messages.length,2);
});

test('quiet, suspended and revoked accounts consume no budget', async t => {
  const {pool,actors} = await lifecycleFixture(t);
  const zone = (await pool.query(`SELECT name FROM pg_timezone_names
    WHERE extract(hour FROM now() AT TIME ZONE name)=9 LIMIT 1`)).rows[0].name;
  for (const name of ['owner','member','manager']) {
    const id = actors[name]!.user.id;
    await preference(pool,id,zone);
    if (name !== 'owner') await pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
      SELECT id,$1,workspace_id,project_id,now() FROM cards WHERE id='card'`,[id]);
  }
  await pool.query("UPDATE cards SET due_date=current_date-3 WHERE id='card'");
  await pool.query('UPDATE users SET suspended_at=now() WHERE id=$1',[actors.manager!.user.id]);
  await pool.query('DELETE FROM board_grants WHERE user_id=$1',[actors.member!.user.id]);
  await sendSummaries(pool,{appOrigin:'https://example.org',send:async()=>assert.fail('unexpected summary')});
  assert.equal((await pool.query('SELECT attempts FROM summary_budget')).rows[0].attempts,0);
});

test('mounted preference and unsubscribe routes enforce session and capability boundaries',async t=>{
  const {request,app} = await lifecycleFixture(t);
  assert.equal((await request('GET','/session/summary')).status,200);
  assert.equal((await request('PUT','/session/summary','owner',{enabled:true,timezone:'bad/zone'})).status,400);
  const saved = await request('PUT','/session/summary','owner',{enabled:true,timezone:'UTC'});
  assert.equal(saved.status,200);
  assert.equal((await saved.json() as any).data.enabled,true);
  assert.equal((await app.request('/api/v1/session/unsubscribe?key=invalid',{method:'POST'})).status,404);
});

test('pre-rollout preferences cannot report a successful write', async t => {
  const f = await lifecycleFixture(t,41);
  const response = await f.request('PUT','/session/summary','owner',{enabled:true,timezone:'UTC'});
  assert.equal(response.status,409);
});

test('interrupted summary grants disable reads and reject writes',async t=>{
  const f = await lifecycleFixture(t, false, true);
  await f.withholdUpdate('summary_budget');
  const result = await f.request('GET','/session/summary');
  assert.deepEqual(await result.json(),{data:{available:false,enabled:false}});
  const write = await f.request('PUT','/session/summary','owner',{enabled:true,timezone:'UTC'});
  assert.equal(write.status,409);
});

test('daily summary budget reservation prevents early time zones from starving later ones', async t => {
  const { pool, actors } = await lifecycleFixture(t, false, true);
  const earlyZone = (await pool.query(`SELECT name FROM pg_timezone_names
    WHERE extract(hour FROM now() AT TIME ZONE name)=9 LIMIT 1`)).rows[0].name;
  const lateZone = (await pool.query(`SELECT name FROM pg_timezone_names
    WHERE extract(hour FROM now() AT TIME ZONE name)=12 LIMIT 1`)).rows[0].name;
  await pool.query("UPDATE cards SET due_date='2020-01-01' WHERE id='card'");
  const created = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    createDevUserAndSession(`tz-${i}@flowboard.example`, `TZ User ${i}`, pool)));
  const emailToId = new Map(created.map(item => [item.user.email, item.user.id]));
  const ids = created.map(item => item.user.id).sort();
  const earlyIds = ids.slice(0, 18);
  const lateIds = ids.slice(18, 20);
  for (const id of ids) {
    await pool.query(`INSERT INTO project_memberships(id,project_id,workspace_id,user_id,role,status,created_at,updated_at)
      VALUES($1,'prj','ws',$2,'member','active',NOW(),NOW())`, ['pm_tz_' + id, id]);
    await pool.query(`INSERT INTO board_grants(board_id,project_id,workspace_id,user_id,granted_by)
      VALUES('brd','prj','ws',$1,$2)`, [id, actors.owner!.user.id]);
    await pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
      VALUES('card',$1,'ws','prj',now())`, [id]);
    await preference(pool, id, earlyIds.includes(id) ? earlyZone : lateZone);
  }
  const sent: string[] = [];
  const mailer: Mailer = {
    appOrigin: 'https://example.org',
    async send(message) {
      sent.push(emailToId.get(message.to)!);
      return { status: 'sent', providerMessageId: 'fake' };
    },
  };
  // Day 1: 16 of the 18 early users consume the cap of 16 across two runs.
  await sendSummaries(pool, mailer, 16);
  await sendSummaries(pool, mailer, 16);
  await sendSummaries(pool, mailer, 16);
  assert.deepEqual([...sent].sort(), [...earlyIds.slice(0, 16)].sort());
  // Day 2: reset daily budget and move Day 1 recipients back one day; late users remain NULL.
  sent.length = 0;
  await pool.query('UPDATE daily_summary SET last_day = last_day - 1 WHERE last_day IS NOT NULL');
  await pool.query('UPDATE summary_budget SET attempts = 0');
  // First run serves 14 early users (2 remaining slots stay reserved for the 2 NULL late users).
  await sendSummaries(pool, mailer, 16);
  assert.equal(sent.length, 14);
  assert.equal((await pool.query('SELECT attempts FROM summary_budget')).rows[0].attempts, 14);
  // Repeating while late users are still outside 09:00-11:59 must NOT spend those 2 slots on early users.
  await sendSummaries(pool, mailer, 16);
  assert.equal(sent.length, 14);
  assert.equal((await pool.query('SELECT attempts FROM summary_budget')).rows[0].attempts, 14);
  // Once the late time zone enters 09:00, both late users receive their summary.
  await pool.query('UPDATE daily_summary SET timezone = $1 WHERE user_id = ANY($2::text[])', [earlyZone, lateIds]);
  await sendSummaries(pool, mailer, 16);
  assert.deepEqual(sent.slice(14).sort(), [...lateIds].sort());
  assert.equal((await pool.query('SELECT attempts FROM summary_budget')).rows[0].attempts, 16);
});

test('sendSummaries skips when summary_budget update privilege is missing', async t => {
  const f = await lifecycleFixture(t, false, true);
  const ownerId = f.actors.owner!.user.id;
  const zone = (await f.pool.query(`SELECT name FROM pg_timezone_names
    WHERE extract(hour FROM now() AT TIME ZONE name)=9 LIMIT 1`)).rows[0].name;
  await f.pool.query("UPDATE cards SET due_date='2020-01-01' WHERE id='card'");
  await f.pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
    VALUES('card',$1,'ws','prj',now())`, [ownerId]);
  await preference(f.pool, ownerId, zone);
  await f.withholdUpdate('summary_budget');
  await sendSummaries(f.pool, { appOrigin: 'https://example.org', send: async () => assert.fail('unexpected summary') }, 10);
  assert.equal((await f.pool.query('SELECT attempts FROM summary_budget')).rowCount, 0);
});

test('summaryCap rejects invalid values and delivery distinguishes account refusals from bounces', async t => {
  assert.equal(summaryCap(undefined), 250);
  assert.equal(summaryCap('10'), 10);
  assert.equal(summaryCap('250'), 250);
  for (const bad of ['', '0', '-1', '251', '1.5', 'abc']) {
    assert.throws(() => summaryCap(bad), /Invalid DAILY_SUMMARY_CAP/);
  }
  const { pool, actors } = await lifecycleFixture(t, false, true);
  const ownerId = actors.owner!.user.id;
  const zone = (await pool.query(`SELECT name FROM pg_timezone_names
    WHERE extract(hour FROM now() AT TIME ZONE name)=9 LIMIT 1`)).rows[0].name;
  await pool.query("UPDATE cards SET due_date='2020-01-01' WHERE id='card'");
  await pool.query(`INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at)
    VALUES('card',$1,'ws','prj',now())`, [ownerId]);
  await preference(pool, ownerId, zone);
  for (const reason of ['brevo_http_401', 'brevo_http_402', 'brevo_http_403']) {
    await pool.query('UPDATE daily_summary SET last_day = NULL');
    await pool.query('DELETE FROM summary_budget');
    await assert.rejects(
      () => sendSummaries(pool, { appOrigin: 'https://example.org', send: async () => ({ status: 'permanent', reason }) }, 10),
      /Daily summary delivery failed/,
    );
  }
  await pool.query('UPDATE daily_summary SET last_day = NULL');
  await pool.query('DELETE FROM summary_budget');
  await sendSummaries(pool, { appOrigin: 'https://example.org', send: async () => ({ status: 'permanent', reason: 'brevo_http_400' }) }, 10);
  assert.equal((await pool.query('SELECT attempts FROM summary_budget')).rows[0].attempts, 1);
});

test('summary routes refuse cross-site requests and PATs, and GET unsubscribe rejects invalid keys', async t => {
  const { pool, actors, app } = await lifecycleFixture(t);
  const csrf = await app.request('http://localhost/api/v1/session/summary', {
    method: 'PUT',
    headers: {
      cookie: `flowboard_session=${actors.owner!.session.id}`,
      origin: 'https://evil.example',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ enabled: true, timezone: 'UTC' }),
  });
  assert.equal(csrf.status, 403);
  const { token } = await createPersonalAccessToken(pool, {
    userId: actors.owner!.user.id, name: 'Summary PAT', projectId: 'prj', scopes: ['projects:read'], expiresInDays: 1,
  });
  assert.equal((await app.request('http://localhost/api/v1/session/summary', {
    headers: { authorization: `Bearer ${token}` },
  })).status, 403);
  assert.equal((await app.request('http://localhost/api/v1/session/summary', {
    method: 'PUT',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ enabled: true, timezone: 'UTC' }),
  })).status, 403);
  assert.equal((await app.request('/api/v1/session/unsubscribe?key=invalid')).status, 404);
  assert.equal((await app.request('/api/v1/session/unsubscribe')).status, 404);
});
