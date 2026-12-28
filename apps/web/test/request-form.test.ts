import test from 'node:test';
import assert from 'node:assert/strict';
import { signinPathFor } from '../src/lib/return-path.ts';

test('request link survives sign-in without carrying unrelated parameters',()=>{
  const key = crypto.randomUUID()+crypto.randomUUID();
  const path = signinPathFor('/request','?key='+key+'&board=private');
  assert.equal(new URL(path,'https://example.test').searchParams.get('next'),'/request?key='+key);
  assert.equal(signinPathFor('/request','?key=//evil.example'),'/signin?next=%2Frequest');
});
