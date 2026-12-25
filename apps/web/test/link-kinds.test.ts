import assert from 'node:assert/strict';
import test from 'node:test';
import { cardDocumentLinkSchema } from '@flowboard/contracts';
import { describeLink, linkSummary } from '../src/lib/link-kinds.ts';

const cases: [string, string, string, string][] = [
  ['https://github.com/acme/site/pull/42', 'GitHub · Pull request #42 · acme/site', 'pull', 'site PR #42'],
  ['https://github.com/acme/site/pull/42/files', 'GitHub · Pull request #42 · acme/site', 'pull', 'site PR #42'],
  ['https://github.com/acme/site/issues/7#issuecomment-1', 'GitHub · Issue #7 · acme/site', 'issue', 'site issue #7'],
  ['https://github.com/acme/site/commit/0123456789abcdef', 'GitHub · Commit 0123456 · acme/site', 'commit', 'site commit 0123456'],
  ['https://github.com/acme/site/tree/feat/new-nav', 'GitHub · Branch · acme/site', 'branch', 'site branch feat/new nav'],
  ['https://github.com/acme/site', 'GitHub · Repository · acme/site', 'repo', 'acme/site'],
  ['https://github.com/acme/site/pull/abc', 'GitHub · Repository · acme/site', 'repo', 'acme/site'],
  ['https://gitlab.com/a/b/c/-/merge_requests/9', 'GitLab · Merge request !9 · a/b/c', 'pull', 'c MR !9'],
  ['https://bitbucket.org/acme/site/pull-requests/3', 'Bitbucket · Pull request #3 · acme/site', 'pull', 'site PR #3'],
  ['https://www.figma.com/design/AbC/Home-page-v2?node-id=1-2', 'Figma · Design', 'design', 'Home page v2'],
  ['https://www.figma.com/board/AbC/Ideas', 'Figma · FigJam board', 'board', 'Ideas'],
  ['https://docs.google.com/spreadsheets/d/x/edit', 'Google Sheets', 'sheet', 'Google Sheets'],
  ['https://docs.google.com/presentation/d/x/edit', 'Google Slides', 'slides', 'Google Slides'],
  ['https://docs.google.com/document/d/x/edit', 'Google Docs', 'doc', 'Google Docs'],
  ['https://drive.google.com/drive/folders/x', 'Google Drive · Folder', 'folder', 'Google Drive Folder'],
  ['https://drive.google.com/file/d/x/view', 'Google Drive · File', 'file', 'Google Drive File'],
  ['https://acme.atlassian.net/browse/WEB-12', 'Jira · WEB-12', 'task', 'WEB-12'],
  ['https://www.notion.so/acme/Launch-plan-0123456789abcdef0123456789abcdef', 'Notion · Page', 'doc', 'Launch plan'],
  ['https://youtu.be/xyz', 'YouTube · Video', 'video', 'YouTube Video'],
  ['https://studio.co/brief', 'studio.co', 'web', 'studio.co'],
];

test('links are described from their address, with a usable suggested name', () => {
  for (const [url, summary, icon, title] of cases) {
    const info = describeLink(url);
    assert.equal(linkSummary(info), summary, url);
    assert.equal(info.icon, icon, url);
    assert.equal(info.suggestedTitle, title, url);
    assert.equal(cardDocumentLinkSchema.safeParse({ title: info.suggestedTitle, url }).success, true, url);
  }
});

test('look-alike sites are never shown as a known tool', () => {
  for (const url of ['https://github.com.evil.co/acme/site/pull/1', 'https://notgithub.com/a/b/pull/1', 'https://figma.com.co/design/x/y', 'https://evilnotion.so/x', 'https://evilslack.com/x', 'https://mygithub.com/a']) {
    const info = describeLink(url);
    assert.equal(info.icon, 'web', url);
    assert.equal(info.tool, new URL(url).hostname, url);
  }
});

test('odd addresses still give a printable name of at most 100 characters', () => {
  for (const url of [`https://www.figma.com/design/x/${'a'.repeat(300)}`, 'https://www.figma.com/design/x/%E0%A4%A', 'https://www.figma.com/design/x/a%00%E2%80%AEb', 'https://github.com/', 'https://linear.app/a/issue', 'nonsense']) {
    const title = describeLink(url).suggestedTitle;
    assert.ok(title.length > 0 && title.length <= 100, url);
    assert.doesNotMatch(title, /[\p{Cc}\p{Cf}]/u);
  }
});
