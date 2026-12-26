import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { figmaEmbed } from '../src/lib/figma-embed.ts';

const KEY = 'AbC123dEf456GhI789jK';
const src = (address: string) => figmaEmbed(address)?.src ?? null;

test('every supported file type becomes the official embed address', () => {
  assert.equal(src(`https://www.figma.com/design/${KEY}/Home-page?node-id=12-345&t=secret-share`), `https://embed.figma.com/design/${KEY}?embed-host=flowboard&node-id=12-345`);
  assert.equal(src(`https://figma.com/file/${KEY}/Old-link?node-id=1%3A2`), `https://embed.figma.com/design/${KEY}?embed-host=flowboard&node-id=1-2`);
  assert.equal(src(`https://www.figma.com/proto/${KEY}?node-id=1-2&starting-point-node-id=3-4&scaling=x`), `https://embed.figma.com/proto/${KEY}?embed-host=flowboard&node-id=1-2&starting-point-node-id=3-4`);
  for (const type of ['board', 'slides', 'deck']) assert.equal(src(`https://www.figma.com/${type}/${KEY}`), `https://embed.figma.com/${type}/${KEY}?embed-host=flowboard`);
});

test('anything else has no preview', () => {
  for (const address of ['', 'nonsense', `http://www.figma.com/design/${KEY}`, `https://figma.com.evil.test/design/${KEY}`, `https://evil.test/www.figma.com/design/${KEY}`, `https://www.figma.com:8443/design/${KEY}`,
    `https://user:pass@www.figma.com/design/${KEY}`, `https://www.figma.com@evil.test/design/${KEY}`, `https://sub.figma.com/design/${KEY}`, `https://www.figma.com/make/${KEY}`, `https://www.figma.com/community/file/${KEY}`,
    'https://www.figma.com/design/short', `https://www.figma.com/design/${KEY}%2F..%2Fx`, 'https://www.figma.com/design/AbC123dEf456"onload=', `https://www.figma.com/constructor/${KEY}`, `https://www.figma.com/__proto__/${KEY}`,
    `https://www.figma.com/design/${KEY}/branch/${KEY}/Name`, `javascript:alert(1)//www.figma.com/design/${KEY}`]) assert.equal(src(address), null, address);
});

test('odd node ids are dropped, not passed on', () => {
  for (const node of ['1-2"><script>', '1-2&x=y', '../..', 'I1-2;3-4', '-1-2']) assert.equal(src(`https://www.figma.com/design/${KEY}?node-id=${encodeURIComponent(node)}`), `https://embed.figma.com/design/${KEY}?embed-host=flowboard`);
});

test('the site policy allows frames from the Figma embed host and nowhere else', () => {
  const headers = fs.readFileSync(new URL('../public/_headers', import.meta.url), 'utf8');
  const policy = /Content-Security-Policy:\s*(.+)/.exec(headers)![1]!.split(';').map((part) => part.trim());
  assert.deepEqual(policy.filter((part) => part.startsWith('frame-src')), ['frame-src https://embed.figma.com']);
  assert.ok(policy.includes("frame-ancestors 'none'") && policy.includes("default-src 'self'") && policy.includes("connect-src 'self'"));
});

test('a branch link never previews the main file, however it is written', () => {
  for (const path of ['ABC123456789/branch/XYZ987654321', 'ABC123456789/My-File/branch/XYZ987654321/Branch', 'ABC123456789/%62ranch/XYZ987654321', 'ABC123456789/%E0%A4%A'])
    assert.equal(figmaEmbed(`https://www.figma.com/design/${path}`), null, path);
  assert.match(figmaEmbed('https://www.figma.com/design/ABC123456789/Branch-page')!.src, /design\/ABC123456789\?/);
});
