import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { ACTIVITY_ACTIONS, GITHUB_DELIVERY_RESULTS, PULL_REQUEST_STATES } from '@flowboard/contracts';
import { activityActor, describeActivity } from '../src/lib/activity.ts';
import { DELIVERY_TEXT, PULL_REQUEST_LABEL, readRepositories } from '../src/lib/github.ts';
import { proxyApiRequest } from '../src/lib/pages-api-proxy.ts';

test('GitHub history names GitHub, not the person who connected the project', () => {
  const line = (action: string, safeChanges: object, subject?: 'a card') => `${activityActor(action, 'Priya')} ${describeActivity({ action, safeChanges } as never, subject).text}`;
  assert.equal(line('pull_request_opened', { number: 12, repository: 'acme/website' }), 'GitHub opened pull request #12 for this card');
  assert.equal(line('pull_request_linked', { number: 12 }), 'GitHub linked pull request #12 to this card');
  assert.equal(line('pull_request_merged', {}, 'a card'), 'GitHub merged a pull request for a card');
  assert.equal(line('pull_request_closed', { number: 12 }), 'GitHub closed pull request #12 for this card without merging');
  assert.equal(line('pull_request_merged', { number: 12, purged: true }), 'GitHub merged a pull request for this card');
  assert.equal(line('pull_request_merged', { number: '<b>1</b>' }), 'GitHub merged a pull request for this card');
  assert.equal(line('github_connected', {}), 'Priya connected this project to GitHub');
  assert.equal(line('card_created', {}), 'Priya created this card');
  for (const action of ACTIVITY_ACTIONS.filter((a) => /^(github|pull_request)_/.test(a))) assert.notEqual(describeActivity({ action, safeChanges: {} } as never).category, 'Other', action);
});

test('every state and delivery result has words', () => {
  for (const state of PULL_REQUEST_STATES) assert.ok(PULL_REQUEST_LABEL[state]);
  for (const result of GITHUB_DELIVERY_RESULTS) assert.ok(DELIVERY_TEXT[result]);
});

test('repositories can be typed or pasted, and a mistake is named', () => {
  assert.deepEqual(readRepositories(' '), { repositories: [], problem: null });
  assert.deepEqual(readRepositories('Acme/Website\nhttps://github.com/acme/api.git, github.com/acme/website/').repositories, ['acme/website', 'acme/api']);
  assert.match(readRepositories('acme/website notarepo').problem!, /“notarepo” is not a repository/);
  assert.match(readRepositories(Array.from({ length: 21 }, (_, i) => `a/r${i}`).join('\n')).problem!, /up to 20/);
});

test('the Pages proxy hands a signed delivery to the API byte for byte', async () => {
  const secret = "It's a Secret to Everybody";
  const body = new Uint8Array([...new TextEncoder().encode('{"title":"Größe 🚀",  "a" : 1}\r\n'), 0xff, 0x00]);
  const signature = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
  const url = 'https://flowboard.example/api/v1/webhooks/github/ghc_00000000-0000-4000-8000-000000000001';
  const headers = { 'content-type': 'application/json', 'user-agent': 'GitHub-Hookshot/1', 'x-github-event': 'pull_request', 'x-github-delivery': crypto.randomUUID(), 'x-hub-signature-256': signature };
  let seen: Request | undefined;
  const response = await proxyApiRequest(new Request(url, { method: 'POST', headers, body }), {
    API: { fetch: async (request) => { seen = request; return Response.json({ data: { result: 'processed' } }, { status: 200 }); } },
  });
  assert.equal(response.status, 200);
  assert.equal(seen!.url, url);
  assert.equal(seen!.method, 'POST');
  for (const [name, value] of Object.entries(headers)) assert.equal(seen!.headers.get(name), value, name);
  const received = new Uint8Array(await seen!.arrayBuffer());
  assert.deepEqual(received, body);
  assert.equal('sha256=' + crypto.createHmac('sha256', secret).update(received).digest('hex'), signature);
});
