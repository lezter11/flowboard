import assert from 'node:assert/strict';
import test from 'node:test';
import { branchName, MAX_BRANCH } from '../src/lib/card-copy.ts';

test('a branch name reads like the card', () => {
  assert.equal(branchName('FLO-42', 'Fix login'), 'flo-42-fix-login');
  assert.equal(branchName('FLO-42', "  Don’t crash: Ünïcode & naïve Straße (v2.0)!  "), 'flo-42-dont-crash-unicode-naive-strasse-v2-0');
  assert.equal(branchName('FLO-42', 'Łódź Ærø ﬁx'), 'flo-42-lodz-aero-fix');
  assert.equal(branchName('FLO-42', '修复登录 🎉'), 'flo-42');
  assert.equal(branchName('', '🎉'), 'card');
  // Only the card's own key may appear, or GitHub would link and move the other card as well.
  assert.equal(branchName('WEB-100', 'Fix WEB-42 and web 7'), 'web-100-fix-web42-and-web7');
  assert.equal(branchName('TOP-3', 'Top 10 bugs'), 'top-3-top10-bugs');
});

test('long titles are cut between words', () => {
  const name = branchName('FLO-42', 'Make the quarterly report export work again for every single customer');
  assert.equal(name, 'flo-42-make-the-quarterly-report-export-work-again-for-every');
  assert.equal(branchName('FLO-42', 'x'.repeat(200)), `flo-42-${'x'.repeat(53)}`);
});

test('every result is safe for Git and shells', () => {
  for (const title of ['; rm -rf ~', '$(whoami)', '`id`', '../../etc/passwd', 'a..b', 'topic.lock', '@{-1}', '-force', '~^:?*[\\', 'a//b', 'line\nbreak', "it's \"quoted\"", ' ', `${'a'.repeat(52)} - b`, 'é'.repeat(200), 'İstanbul ışık']) {
    const name = branchName('AB-1', title);
    assert.match(name, /^[a-z0-9]+(-[a-z0-9]+)*$/, title);
    assert.ok(name.length <= MAX_BRANCH);
    assert.ok(name.startsWith('ab-1'));
  }
});
