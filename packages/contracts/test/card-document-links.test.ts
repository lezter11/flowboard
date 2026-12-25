import assert from 'node:assert/strict';
import test from 'node:test';
import { cardDocumentLinkSchema, cardDocumentLinksSchema, updateCardInputSchema } from '../src/index.ts';

const docs = 'https://docs.google.com/document/d/Example-Word_1/edit?usp=sharing&authuser=0#heading=h.example';
const sheets = 'https://docs.google.com/spreadsheets/u/1/d/Example_Excel/edit?gid=3#gid=3&range=A1:D12';
const drive = 'https://drive.google.com/file/d/Example-PDF/view?usp=drive_link&resourcekey=0-abcDEF';

test('card links keep Google files and accept links to the other tools teams use', () => {
  const urls = [
    docs, sheets, drive, 'https://drive.google.com/open?id=Example-Doc&resourcekey=0-1',
    'https://drive.google.com/drive/folders/example',
    'https://github.com/acme/site/pull/42',
    'https://github.com/acme/site/pull/42/files#diff-1',
    'https://gitlab.com/group/sub/project/-/merge_requests/7',
    'https://www.figma.com/design/AbC123/Home-page?node-id=1-2&t=x-0',
    'https://www.canva.com/design/DAF/view',
    'https://acme.atlassian.net/browse/WEB-12',
    'https://en.wikipedia.org/wiki/Kanban_(development)',
    'https://xn--bcher-kva.com/',
    'https://studio.co',
  ];
  for (const url of urls) assert.deepEqual(cardDocumentLinkSchema.parse({ title: ' Report ', url }), { title: 'Report', url });
  assert.deepEqual(updateCardInputSchema.parse({ expectedVersion: 1, documentLinks: [] }), { expectedVersion: 1, documentLinks: [] });
  assert.deepEqual(updateCardInputSchema.parse({ expectedVersion: 1, title: 'Card' }), { expectedVersion: 1, title: 'Card' });
  assert.equal(updateCardInputSchema.safeParse({ expectedVersion: 1 }).success, false);
});

test('card links reject anything that hides its destination, malformed input and duplicates', () => {
  const invalid = [
    'http://docs.google.com/document/d/id/edit',
    'https://docs.google.com@evil.test/document/d/doc/edit',
    'https://user@docs.google.com/document/d/doc/edit',
    'https://user:pass@github.com/acme/site',
    'https://docs.google.com:443/document/d/doc/edit',
    'https://github.com:8443/acme/site',
    'https://docs.google.com/route/../document/d/doc/edit',
    'https://docs.google.com/%2e/document/d/doc/edit',
    'https://docs.google.com/%2E%2e/document',
    'https://github.com\\@evil.com/',
    'https://127.0.0.1/admin', 'https://2130706433/', 'https://0x7f.1/', 'https://[::1]/', 'https://10.0.0.8/',
    'https://localhost/', 'https://printer.local/', 'https://metadata.google.internal/computeMetadata', 'https://intranet/',
    'https://gіthub.com/acme/site', // Cyrillic letter
    'https://github.com./acme', 'https://-bad.com/', 'https://a..com/',
    'https:github.com/acme', 'https:///github.com/acme', '//github.com/acme',
    'javascript:alert(1)', 'data:text/html,hi', 'file:///etc/passwd', 'ftp://files.example.com/a',
    'https://github.com/a b', 'https://github.com/a\nb', 'https://github.com/\u202egnp.exe',
    'https://github.com/' + 'a'.repeat(2_000),
    '',
  ];
  for (const url of invalid) {
    const result = cardDocumentLinksSchema.safeParse([{ title: 'Report', url }]);
    assert.equal(result.success, false, url.slice(0, 100));
  }
  assert.equal(cardDocumentLinksSchema.safeParse([{ title: 'Report', url: docs }, { title: 'Again', url: docs.replace('docs.google.com', 'DOCS.GOOGLE.COM') }]).success, false);
  assert.equal(cardDocumentLinksSchema.safeParse([{ title: 'One', url: 'https://github.com/Acme/site' }, { title: 'Two', url: 'https://github.com/acme/site' }]).success, true);
  assert.equal(cardDocumentLinksSchema.safeParse(Array.from({ length: 11 }, (_, i) => ({ title: 'Report', url: `https://drive.google.com/file/d/file${i}/view` }))).success, false);
  for (const title of ['', 'a'.repeat(101), 'abc\u0000', 'abc\u202e', 'abc\ud800']) {
    assert.equal(cardDocumentLinkSchema.safeParse({ title, url: docs }).success, false);
  }
  assert.equal(cardDocumentLinkSchema.safeParse({ title: 'Report', url: docs, preview: true }).success, false);
});
