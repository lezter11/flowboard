import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import test from 'node:test';
import {
  cardNumbersIn, cleanLine, deriveSecret, readPullRequestEvent, verifySignature, webhookKey,
} from '../src/services/github-webhook.ts';
import { githubFixture, prPayload, setEnv, sign, testCursorSecret } from './support/github-fixture.ts';

const bytes = (text: string) => new TextEncoder().encode(text);

test('signature: the test values GitHub publishes', () => {
  // docs.github.com, "Validating webhook deliveries", read 2026-12-26.
  const secret = "It's a Secret to Everybody", good = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
  assert.equal(verifySignature(secret, bytes('Hello, World!'), good), true);
  assert.equal(verifySignature(secret, bytes('Hello, World?'), good), false);
  assert.equal(verifySignature('another secret', bytes('Hello, World!'), good), false);
  for (const bad of [undefined, '', good.slice(7), good.toUpperCase(), good + '0', good.replace('sha256', 'sha1'), 'sha256=' + '0'.repeat(64)]) {
    assert.equal(verifySignature(secret, bytes('Hello, World!'), bad), false, String(bad));
  }
  const unicode = 'Größe 🚀';
  assert.equal(verifySignature(secret, bytes(unicode), sign(secret, unicode)), true, 'UTF-8 bytes');
});

test('secret: needs a real Worker key, differs per connection and salt, and never equals a cursor signature', () => {
  assert.equal(webhookKey(undefined), null);
  assert.equal(webhookKey('short'), null);
  const worker = testCursorSecret(), key = webhookKey(worker)!, salt = 'a'.repeat(64);
  const secret = deriveSecret(key, 'ghc_1', salt);
  assert.match(secret, /^fbgh_[0-9a-f]{64}$/);
  assert.equal(deriveSecret(webhookKey(worker)!, 'ghc_1', salt), secret, 'the same after a restart');
  assert.notEqual(deriveSecret(key, 'ghc_2', salt), secret);
  assert.notEqual(deriveSecret(key, 'ghc_1', 'b'.repeat(64)), secret);
  assert.notEqual(webhookKey(testCursorSecret())!.id, key.id, 'a changed Worker key is noticed');
  assert.equal(secret.includes(crypto.createHmac('sha256', worker).update(`ghc_1:${salt}`).digest('hex')), false);
});

test('card keys: whole keys with this project prefix, any case, in order, bounded and fast', () => {
  assert.deepEqual(cardNumbersIn(['feat/web-12-login', '[WEB-7] Fix WEB-12', 'closes WEB-9.'], 'WEB'), ['12', '7', '9']);
  assert.deepEqual(cardNumbersIn(['feature_WEB-3_x', 'XWEB-1 WEB-2b WEB-04 WEB- WEB-0 OPS-5 WEB–6'], 'WEB'), ['3']);
  assert.deepEqual(cardNumbersIn([Array.from({ length: 30 }, (_, i) => `WEB-${i + 1}`).join(' ')], 'WEB').length, 10);
  const started = performance.now();
  for (const hostile of ['A'.repeat(20_000), 'A-'.repeat(10_000), 'WEB-'.repeat(5_000), '1'.repeat(20_000)]) cardNumbersIn([hostile], 'WEB');
  assert.ok(performance.now() - started < 500);
});

test('payload: only documented shapes on github.com, with a clean title and a link built here', () => {
  const ok = readPullRequestEvent(prPayload({ title: 'Safe\u0000\n\u202Etitle\u200B ' }));
  assert.ok(ok && ok !== 'ignored');
  assert.equal(ok.title, 'Safe title');
  assert.equal(ok.url, 'https://github.com/acme/website/pull/12');
  assert.equal((readPullRequestEvent(prPayload({ title: '\u200B' })) as any).title, 'Pull request #12');
  assert.equal([...cleanLine('🚀'.repeat(400), 300)].length, 300);
  for (const action of ['synchronize', 'labeled', 'assigned', 'brand_new_action']) assert.equal(readPullRequestEvent(prPayload({ action })), 'ignored');
  for (const url of ['https://evil.example/acme/website/pull/12', 'javascript:alert(1)', 'https://github.com/acme/other/pull/12', 'https://github.com/acme/website/pull/13']) {
    assert.equal(readPullRequestEvent(prPayload({ url })), null, url);
  }
  for (const bad of [null, [], {}, { action: 'opened' }, prPayload({ number: -1 }), prPayload({ repository: '../x' }), prPayload({ at: 'yesterday' }), prPayload({ state: 'odd' as never })]) {
    assert.equal(readPullRequestEvent(bad), null);
  }
  const state = (o: object) => (readPullRequestEvent(prPayload(o)) as any).state;
  assert.deepEqual([state({}), state({ draft: true }), state({ state: 'closed' }), state({ state: 'closed', merged: true, draft: true })], ['open', 'draft', 'closed', 'merged']);
});

test('a pull request appears on the card, follows its state, and tells the right people once', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), key = await f.key('card'), id = (a: string) => f.actors[a]!.user.id;
  for (const who of ['member', 'manager', 'outsider']) await f.pool.query("INSERT INTO card_assignees(card_id,user_id,workspace_id,project_id,created_at) VALUES('card',$1,'ws','prj',NOW())", [id(who)]);

  assert.equal(await f.result(await f.deliver(c, { zen: 'Keep it simple.', hook_id: 1 }, { event: 'ping' })), 'pong');
  const base = { branch: `feat/${key.toLowerCase()}-login`, title: 'PRIVATE_REPO_TITLE' };
  assert.equal(await f.result(await f.deliver(c, prPayload({ ...base, draft: true }))), 'processed');
  assert.deepEqual((await f.pulls('card')).map(({ id: _id, ...pr }) => pr), [{
    repository: 'acme/website', number: 12, url: 'https://github.com/acme/website/pull/12', title: 'PRIVATE_REPO_TITLE',
    state: 'draft', authorLogin: 'octocat', updatedAt: '2026-12-26T10:00:00.000Z',
  }]);
  await f.result(await f.deliver(c, prPayload({ ...base, action: 'ready_for_review', at: '2026-12-26T10:01:00Z' })));
  await f.result(await f.deliver(c, prPayload({ ...base, action: 'closed', state: 'closed', at: '2026-12-26T10:02:00Z' })));
  await f.result(await f.deliver(c, prPayload({ ...base, action: 'reopened', at: '2026-12-26T10:03:00Z' })));
  await f.result(await f.deliver(c, prPayload({ ...base, action: 'closed', state: 'closed', merged: true, at: '2026-12-26T10:04:00Z' })));
  assert.equal((await f.pulls('card'))[0].state, 'merged');

  const history = await f.history('card');
  assert.deepEqual(history.map((h) => h.action), ['pull_request_opened', 'pull_request_closed', 'pull_request_reopened', 'pull_request_merged']);
  for (const h of history) {
    assert.deepEqual(h.safe_changes, { number: 12, repository: 'acme/website', source: { type: 'github' } });
    assert.equal(h.actor_id, id('manager'), 'the person who connected the project');
  }
  const feed = await f.read<any[]>(await f.request('GET', '/cards/card/activity', 'viewer'));
  assert.equal(JSON.stringify(feed).includes('PRIVATE_REPO_TITLE'), false, 'history has no pull request title');

  const alerts = (await f.pool.query("SELECT user_id,title,body,link FROM notifications WHERE type='system' ORDER BY created_at,user_id")).rows;
  assert.deepEqual(alerts.map((a) => a.body), ['Pull request #12 was closed without merging.', 'Pull request #12 was closed without merging.', 'Pull request #12 was merged.', 'Pull request #12 was merged.']);
  assert.deepEqual([...new Set(alerts.map((a) => a.user_id))].sort(), [id('manager'), id('member')].sort(), 'an assignee without access gets nothing');
  assert.equal(alerts[0].title, 'Discussion');
  assert.equal(alerts[0].link, '/projects/prj/boards/brd?cardId=card');
  assert.equal((await f.read<any[]>(await f.request('GET', '/notifications', 'member'))).length, 2);

  const status = await f.read(await f.request('GET', '/projects/prj/github', 'owner'));
  assert.equal(status.connection.lastDelivery.result, 'updated');
  // The board itself is not touched: no version bump, so nobody's edit is refused.
  assert.equal(await f.version(), 1);
});

test('one refusal for a wrong address, wrong secret, changed body and another project, and nothing is written', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), other = await f.connect([], 'owner', 'prj2');
  const payload = prPayload({ title: await f.key('card') }), raw = JSON.stringify(payload);
  const unknown = { connection: { id: `ghc_${crypto.randomUUID()}` }, secret: c.secret };
  const attempts: Array<[string, Response]> = [
    ['unknown address', await f.deliver(unknown, payload)],
    ['malformed address', await f.deliver({ connection: { id: 'nope' }, secret: c.secret }, payload)],
    ['wrong secret', await f.deliver({ ...c, secret: 'fbgh_' + '0'.repeat(64) }, payload)],
    ['secret of another project', await f.deliver({ connection: c.connection, secret: other.secret }, payload)],
    ['changed body', await f.deliver(c, null, { raw: raw + ' ', signature: sign(c.secret, raw) })],
    ['no signature', await f.deliver(c, payload, { signature: '' })],
    ['old SHA-1 header only', await f.deliver(c, payload, { signature: '', headers: { 'x-hub-signature': 'sha1=' + '0'.repeat(40) } })],
    ['no delivery id', await f.deliver(c, payload, { delivery: '' })],
    ['signed-in Owner without a signature', await f.deliver(c, payload, { signature: 'sha256=' + '0'.repeat(64), headers: { cookie: `flowboard_session=${f.actors.owner!.session.id}`, origin: 'http://localhost:3000' } })],
    ['unverified ping', await f.deliver(c, {}, { event: 'ping', signature: 'sha256=' + '1'.repeat(64) })],
  ];
  const answers = new Set<string>();
  for (const [name, response] of attempts) {
    assert.equal(response.status, 401, name);
    const { error } = await response.json() as any;
    answers.add(JSON.stringify([error.code, error.message, error.details ?? null]));
  }
  assert.equal(answers.size, 1, 'every refusal reads the same');
  assert.equal(await f.count('github_webhook_deliveries'), 0);
  assert.equal(await f.count('github_pull_requests'), 0);
  assert.equal((await f.pool.query('SELECT 1 FROM project_github_connections WHERE last_delivery_at IS NOT NULL')).rowCount, 0);

  const pat = await f.deliver(c, payload, { headers: { authorization: `Bearer flw_pat_${'a'.repeat(64)}` } });
  assert.equal(pat.status, 401, 'bearer credentials are refused before the route');
});

test('type, size and unused events are refused or ignored cheaply', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect();
  const form = await f.deliver(c, null, { raw: 'payload=%7B%7D', headers: { 'content-type': 'application/x-www-form-urlencoded' } });
  assert.equal(form.status, 400);
  assert.equal((await form.json() as any).error.code, 'INVALID_CONTENT_TYPE');
  const big = await f.deliver(c, prPayload({ body: 'x'.repeat(1024 * 1024) }));
  assert.equal(big.status, 413);
  assert.equal((await f.deliver(c, {}, { headers: { 'content-length': String(25 * 1024 * 1024) } })).status, 413, 'refused by its declared size');
  for (const event of ['push', 'check_run', '']) assert.equal(await f.result(await f.deliver(c, {}, { event }), 202), 'ignored');
  const statements: string[] = [];
  const query = f.pool.query.bind(f.pool);
  (f.pool as any).query = (...args: any[]) => { statements.push(typeof args[0] === 'string' ? args[0] : args[0].text); return (query as any)(...args); };
  assert.equal(await f.result(await f.deliver(c, {}, { event: 'push' }), 202), 'ignored');
  assert.equal(statements.length, 0, 'an unused event costs no query');
  assert.equal(await f.result(await f.deliver(c, prPayload({ action: 'synchronize' })), 202), 'ignored');
  assert.ok(statements.length > 0 && statements.every((s) => /^\s*SELECT/i.test(s)), 'a push to a pull request writes nothing');
  (f.pool as any).query = query;
  for (const raw of ['{', '[]', '"text"', '{"action":"opened"}']) assert.equal((await f.deliver(c, null, { raw })).status, 400, raw);
  // The largest description GitHub allows still fits.
  const key = await f.key('card');
  assert.equal(await f.result(await f.deliver(c, prPayload({ body: `${key} ${'ü'.repeat(65_000)}` }))), 'processed');
});

test('replayed and out-of-order deliveries change nothing', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), title = `${await f.key('card')} work`, delivery = crypto.randomUUID();
  const opened = prPayload({ title });
  assert.equal(await f.result(await f.deliver(c, opened, { delivery })), 'processed');
  assert.equal(await f.result(await f.deliver(c, opened, { delivery })), 'duplicate', 'GitHub redelivery keeps the id');
  assert.equal(await f.result(await f.deliver(c, opened)), 'duplicate', 'the id is not signed, so a copied body with a new id is caught too');
  const merged = prPayload({ title, action: 'closed', state: 'closed', merged: true, at: '2026-12-26T11:00:00Z' });
  assert.equal(await f.result(await f.deliver(c, merged)), 'processed');
  assert.equal(await f.result(await f.deliver(c, prPayload({ title: 'Older title', action: 'edited', at: '2026-12-26T10:30:00Z' }))), 'ignored');
  assert.equal(await f.result(await f.deliver(c, prPayload({ title: 'Same second', action: 'edited', at: '2026-12-26T11:00:00Z' }))), 'ignored', 'a merge is final');
  assert.deepEqual((await f.pulls('card')).map((p) => [p.title, p.state]), [[title, 'merged']]);
  assert.deepEqual((await f.history('card')).map((h) => h.action), ['pull_request_opened', 'pull_request_merged']);
});

test('ten copies at once are applied once, and different pull requests at once are all applied', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), title = await f.key('card');
  const delivery = crypto.randomUUID();
  const same = await Promise.all(Array.from({ length: 10 }, async () => f.result(await f.deliver(c, prPayload({ title }), { delivery }))));
  assert.deepEqual(same.sort(), [...Array(9).fill('duplicate'), 'processed']);
  const many = await Promise.all(Array.from({ length: 8 }, async (_, i) => f.result(await f.deliver(c, prPayload({ title, number: 100 + i })))));
  assert.deepEqual(new Set(many), new Set(['processed']));
  assert.equal((await f.pulls('card')).length, 9);
  const board = await f.read(await f.request('GET', '/boards/brd', 'member'));
  const page = await f.read(await f.request('GET', '/boards/brd/cards', 'member'));
  for (const cards of [board.columns.flatMap((column: any) => column.cards), page]) {
    const card = cards.find((item: any) => item.id === 'card');
    assert.deepEqual(card.pullRequest, { state: 'open', count: 9 });
    assert.equal(JSON.stringify(card).includes('acme/website'), false);
  }
  assert.equal((await f.history('card')).length, 9);
});

test('keys reach only open cards on open boards of the same project', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect();
  const [own, sibling, hidden] = [await f.key('card'), await f.key('sibling_card'), await f.key('private_card')];
  assert.equal(own.split('-')[0], sibling.split('-')[0], 'both projects use the same prefix');
  assert.equal(await f.result(await f.deliver(c, prPayload({ title: `Steal ${sibling}` }))), 'ignored');
  assert.equal((await f.read(await f.request('GET', '/projects/prj/github', 'manager'))).connection.lastDelivery.result, 'no_card');
  assert.equal(await f.count('github_pull_requests'), 0, 'a pull request without a card is not kept');

  // One pull request on two boards: a person without the second board learns nothing about it.
  await f.result(await f.deliver(c, prPayload({ number: 20, title: `${own} and ${hidden}` })));
  assert.equal((await f.pulls('card', 'member')).length, 1);
  assert.equal((await f.request('GET', '/cards/private_card/pull-requests', 'member')).status, 404);
  assert.equal((await f.pulls('private_card', 'owner')).length, 1);
  const seen = JSON.stringify(await f.read(await f.request('GET', '/projects/prj/activity', 'manager')));
  assert.equal(seen.includes('private_card'), false);

  await f.pool.query("UPDATE boards SET archived=TRUE WHERE id='brd3'");
  assert.equal(await f.result(await f.deliver(c, prPayload({ number: 21, title: hidden }))), 'ignored');
  await f.pool.query("UPDATE cards SET state='trashed',deleted_at=NOW(),deleted_by=$1,restore_until=NOW()+INTERVAL '1 day' WHERE id='card'", [f.actors.owner!.user.id]);
  assert.equal(await f.result(await f.deliver(c, prPayload({ number: 22, title: own }))), 'ignored');
  assert.equal((await f.request('GET', '/cards/card/pull-requests', 'owner')).status, 404, 'hidden like the card');
  const before = (await f.history('card')).length;
  // The link waits with the card in Trash, stays current, and is quiet meanwhile.
  await f.result(await f.deliver(c, prPayload({ number: 20, title: `${own} renamed`, action: 'closed', state: 'closed', merged: true, at: '2026-12-26T12:00:00Z' })));
  await f.pool.query("UPDATE cards SET state='active',deleted_at=NULL,deleted_by=NULL,restore_until=NULL WHERE id='card'");
  assert.deepEqual((await f.pulls('card')).map((p) => [p.number, p.state]), [[20, 'merged']]);
  assert.equal((await f.history('card')).length, before);

  await f.pool.query("UPDATE projects SET archived=TRUE WHERE id='prj'");
  assert.equal(await f.result(await f.deliver(c, prPayload({ number: 23, title: own }))), 'ignored');
  assert.equal((await f.pulls('card')).length, 1);
});

test('editing a key moves the link, and a permanently deleted card keeps no pull request', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), own = await f.key('card'), other = await f.key('private_card');
  await f.result(await f.deliver(c, prPayload({ title: other })));
  assert.equal(await f.result(await f.deliver(c, prPayload({ action: 'edited', title: own, at: '2026-12-26T10:05:00Z' }))), 'processed');
  assert.equal((await f.pulls('private_card', 'owner')).length, 0);
  assert.equal((await f.pulls('card')).length, 1);
  assert.deepEqual((await f.history('card')).map((h) => h.action), ['pull_request_linked']);
  await f.result(await f.deliver(c, prPayload({ action: 'edited', title: `${own} ${other}`, at: '2026-12-26T10:06:00Z' })));

  await f.pool.query("UPDATE cards SET state='purged' WHERE id='card'");
  assert.equal(await f.count('card_pull_requests'), 1);
  assert.equal(await f.count('github_pull_requests'), 1, 'another card still shows it');
  await f.pool.query("UPDATE cards SET state='purged' WHERE id='private_card'");
  assert.equal(await f.count('github_pull_requests'), 0);
});

test('repository list, public forks and renamed repositories', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(['Acme/Website']), title = await f.key('card');
  assert.deepEqual(c.connection.repositories, ['acme/website']);
  const last = async () => (await f.read(await f.request('GET', '/projects/prj/github', 'manager'))).connection.lastDelivery.result;
  assert.equal(await f.result(await f.deliver(c, prPayload({ title, repository: 'acme/other', repositoryId: 7 }))), 'ignored');
  assert.equal(await last(), 'repository_not_listed');
  assert.equal(await f.result(await f.deliver(c, prPayload({ title, private: false, headRepositoryId: 999 }))), 'ignored', 'anyone can open one of these');
  assert.equal(await last(), 'public_fork');
  assert.equal(await f.result(await f.deliver(c, prPayload({ title, private: false }))), 'processed');
  assert.equal(await f.result(await f.deliver(c, prPayload({ title, number: 13, headRepositoryId: 999 }))), 'processed', 'a fork of a private repository');
  assert.equal(await f.count('github_pull_requests'), 2);

  const all = await f.connect([], 'owner', 'prj2'), sibling = await f.key('sibling_card');
  await f.result(await f.deliver(all, prPayload({ title: sibling })));
  await f.result(await f.deliver(all, prPayload({ title: sibling, repository: 'acme/renamed', action: 'edited', at: '2026-12-26T10:09:00Z' })));
  assert.deepEqual((await f.pulls('sibling_card', 'owner')).map((p) => [p.repository, p.url]), [['acme/renamed', 'https://github.com/acme/renamed/pull/12']]);
});

test('a new secret, a disconnect and a changed Worker key each stop the old secret at once', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), title = await f.key('card'), path = `/projects/prj/github/${c.connection.id}`;
  await f.result(await f.deliver(c, prPayload({ title })));
  const next = await f.read(await f.request('POST', `${path}/secret`, 'owner', { expectedVersion: 1 }));
  assert.notEqual(next.secret, c.secret);
  assert.equal((await f.deliver(c, prPayload({ title, number: 2 }))).status, 401);
  assert.equal(await f.result(await f.deliver(next, prPayload({ title, number: 2 }))), 'processed');

  setEnv(t, { CURSOR_SECRET: testCursorSecret() });
  assert.equal((await f.deliver(next, prPayload({ title, number: 3 }))).status, 401);
  assert.equal((await f.read(await f.request('GET', '/projects/prj/github', 'owner'))).connection.needsNewSecret, true);
  const repaired = await f.read(await f.request('POST', `${path}/secret`, 'manager', { expectedVersion: 2 }));
  assert.equal(repaired.connection.needsNewSecret, false);
  assert.equal(await f.result(await f.deliver(repaired, prPayload({ title, number: 3 }))), 'processed');

  await f.read(await f.request('DELETE', path, 'manager'));
  assert.equal((await f.deliver(repaired, prPayload({ title, number: 4 }))).status, 401);
  assert.equal((await f.pulls('card')).length, 3, 'what cards already show stays');
});

test('a connection that changes between the signature check and the write is refused', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), title = await f.key('card');
  const holder = await f.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('UPDATE project_github_connections SET secret_salt=$2, version=version+1 WHERE id=$1', [c.connection.id, 'c'.repeat(64)]);
    const waiting = f.deliver(c, prPayload({ title }));
    // Wait for the real lock queue, not a guessed delay.
    for (let i = 0; i < 100; i++) {
      const blocked = await f.pool.query("SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND wait_event_type='Lock'", [f.schema]);
      if (blocked.rowCount) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    await holder.query('COMMIT');
    assert.equal((await waiting).status, 401);
  } finally { holder.release(); }
  assert.equal(await f.count('github_webhook_deliveries'), 0);
});

test('a busy board answers 503, saves nothing, and the same delivery then works', async (t) => {
  const f = await githubFixture(t);
  const c = await f.connect(), payload = prPayload({ title: await f.key('card') }), delivery = crypto.randomUUID();
  const holder = await f.pool.connect();
  try {
    await holder.query('BEGIN');
    await holder.query("SELECT id FROM boards WHERE id='brd' FOR UPDATE");
    const response = await f.deliver(c, payload, { delivery });
    assert.equal(response.status, 503);
    assert.equal(await f.count('github_webhook_deliveries'), 0);
  } finally { await holder.query('ROLLBACK'); holder.release(); }
  assert.equal(await f.result(await f.deliver(c, payload, { delivery })), 'processed');
});
