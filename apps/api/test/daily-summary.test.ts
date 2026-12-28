import test from 'node:test';
import assert from 'node:assert/strict';
import type pg from 'pg';
import { BrevoMailer } from '../src/services/mailer.ts';
import { softBindingsFor, windowBucketsFor } from '../src/services/rate-limit.ts';
import { preference, sendSummaries, unsubscribeHash } from '../src/adapters/daily-summary.ts';

test('before migration the switch is unavailable and scheduled mail stays quiet', async () => {
  const pool = { query: async (sql: string) => {
    assert.match(sql,/to_regclass/);
    return { rows:[{ready:false}] };
  }} as unknown as pg.Pool;
  assert.deepEqual(await preference(pool,'me','UTC'),{available:false,enabled:false});
  await sendSummaries(pool,{appOrigin:'https://example.org',send:async()=>assert.fail('unexpected mail')});
});

test('invalid limits and missing mail configuration do no work', async () => {
  const pool = {} as pg.Pool;
  await sendSummaries(pool,null);
  for (const limit of [0,-1,NaN,1.5,Infinity]) {
    await sendSummaries(pool,{appOrigin:'https://example.org',send:async()=>assert.fail()},limit);
  }
});

test('the committed claim precedes delivery and a last-minute removal prevents it', async () => {
  const entry = {email:'sample@example.org',unsubscribe_key:unsubscribeHash(crypto.randomUUID()),overdue:'2',today:'1',mentions:'3',assignments:'4'};
  for (const removed of [true,false]) {
    let committed = false;
    let sent = false;
    let released = false;
    const pool = {
      query: async (sql:string) => {
        if (sql.includes('to_regclass')) return {rows:[{ready:true}]};
        if (sql.includes('WITH items') && committed) return {rows:removed ? [] : [entry]};
        return {rows:[{user_id:'me'}]};
      },
      connect: async () => ({
        release() { released=true; },
        async query(sql:string, args?:string[]) {
          if (sql.includes('SET unsubscribe_key')) entry.unsubscribe_key=args![1]!;
          if (sql==='COMMIT') committed=true;
          if (sql.includes('WITH items')) return {rows:committed && removed ? [] : [entry]};
          return {rowCount:1,rows:[{day:"2026-01-01"}]};
        },
      }),
    } as unknown as pg.Pool;
    await sendSummaries(pool,{appOrigin:'https://example.org',async send(message) {
      assert.equal(committed,true);
      assert.match(message.text,/Overdue: 2/);
      assert.match(message.html,/Unread mentions: 3/);
      assert.equal(released,true);
      assert.equal(unsubscribeHash(new URL(message.unsubscribeUrl!).searchParams.get('key')!),entry.unsubscribe_key);
      for (const body of [message.text,message.html]) assert.ok(body.includes(message.unsubscribeUrl!));
      sent=true;
      return {status:'sent',providerMessageId:'fake'};
    }});
    assert.equal(sent,!removed);
  }
});

test('public confirmation previews stay at the edge and one-click writes have a database limit', () => {
  const path = '/api/v1/session/unsubscribe';
  assert.deepEqual(softBindingsFor('GET',path),['FB_RL_WRITES']);
  assert.deepEqual(windowBucketsFor('GET',path),[]);
  assert.deepEqual(windowBucketsFor('POST',path),['unsubscribe']);
});

test('Brevo sends one-click headers on summaries only', async () => {
  const url = 'https://example.org/api/v1/session/unsubscribe?key='+crypto.randomUUID();
  const headers: unknown[]=[];
  const mailer = new BrevoMailer('fake',{fromEmail:'sender@example.org',fromName:'Flowboard',appOrigin:'https://example.org'},
    async (_,init) => {
      headers.push(JSON.parse(String(init?.body)).headers);
      return Response.json({messageId:'fake'});
    });
  const message = {to:'person@example.org',subject:'Summary',html:'test',text:'test'};
  await mailer.send(message);
  await mailer.send({...message,unsubscribeUrl:url});
  assert.deepEqual(headers,[undefined,{
    'List-Unsubscribe':'<'+url+'>',
    'List-Unsubscribe-Post':'List-Unsubscribe=One-Click',
  }]);
});
