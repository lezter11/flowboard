#!/usr/bin/env node
// Puts the current commit on UAT or production, and refuses unless GitHub's checks passed on exactly that commit.
//   node scripts/deploy.mjs uat --check          only looks, changes nothing
//   node scripts/deploy.mjs uat [--website-only]
//   node scripts/deploy.mjs production
// It uses your existing Cloudflare and GitHub logins, builds in a clean copy, deploys the API and then the website,
// checks that they answer, and prints what to type to go back.
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checksVerdict } from './lib/checks-verdict.mjs';
import { prompt } from './lib/hidden-prompt.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const REPOSITORY = 'lezter11/flowboard';
const TARGETS = {
  uat: { site: 'https://flowboard-app-uat.pages.dev', pages: 'flowboard-app-uat', env: ['--env', 'uat'], config: 'wrangler.uat.jsonc', branch: 'uat' },
  production: { site: 'https://flowboard-app.pages.dev', pages: 'flowboard-app', env: [], config: 'wrangler.prod.jsonc', branch: 'main' },
};
const name = process.argv[2]; const flags = new Set(process.argv.slice(3));
const target = Object.hasOwn(TARGETS, name ?? '') ? TARGETS[name] : null;
if (!target || [...flags].some((flag) => !['--check', '--website-only'].includes(flag))) { console.error('Use: node scripts/deploy.mjs uat|production [--check] [--website-only]'); process.exit(2); }

class Refused extends Error {}
function run(program, args, { cwd = root, env = {}, quiet = true } = {}) {
  const result = spawnSync(program, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8', stdio: ['ignore', 'pipe', quiet ? 'pipe' : 'inherit'], maxBuffer: 64e6 });
  if (result.error || result.status !== 0) throw new Refused(`"${[program, ...args.slice(0, 3)].join(' ')}" failed.${quiet ? `\n${String(result.stderr ?? '').trim().split('\n').slice(-6).join('\n')}` : ''}`);
  return result.stdout.trim();
}
const git = (...args) => run('git', args);
const wrangler = (args, options) => run('npx', ['--no-install', 'wrangler', ...args], options);

function current() {
  const text = wrangler(['deployments', 'status', '--json', ...target.env], { cwd: path.join(root, 'apps/api') });
  const versions = JSON.parse(text.slice(text.indexOf('{'))).versions ?? [];
  const list = JSON.parse((() => { const out = wrangler(['pages', 'deployment', 'list', '--project-name', target.pages, '--json']); return out.slice(out.indexOf('[')); })());
  const live = list.find((item) => (item.Environment ?? item.environment) === 'Production') ?? {};
  return { worker: versions.map((item) => item.version_id).join(', ') || 'unknown', pages: live.Id ?? live.id ?? 'unknown' };
}

async function answers(address, wanted, tries = 6) {
  for (let left = tries; left > 0; left -= 1) {
    const response = await fetch(target.site + address, { redirect: 'manual', signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (response?.status === wanted) return true;
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  return false;
}

async function main() {
  const commit = git('rev-parse', 'HEAD');
  if (git('status', '--porcelain')) throw new Refused('there are unsaved changes. Commit them first, so what is checked is what goes live.');
  const runs = JSON.parse(run('gh', ['run', 'list', '--repo', REPOSITORY, '--workflow', 'ci.yml', '--commit', commit, '--event', 'push', '--limit', '20', '--json', 'databaseId,headSha,status,conclusion']));
  const problem = checksVerdict(runs, commit);
  if (problem) throw new Refused(problem);
  const before = current();
  console.log(`Commit   ${commit.slice(0, 7)} ${git('log', '-1', '--format=%s')}\nChecks   passed on GitHub\nLive now API ${before.worker}\n         website ${before.pages}`);
  if (flags.has('--check')) { console.log('\nReady. Nothing was changed.'); return; }

  if (name === 'production') {
    const terminal = prompt();
    try {
      console.log('\nBefore production, all of these must be true:\n  - it was tested on UAT and the independent review passed\n  - today\'s backup says "OK: restored"\n  - the database upgrades ran and both OK lines appeared');
      if (await terminal.ask('\nType DEPLOY PRODUCTION to go live: ') !== 'DEPLOY PRODUCTION') throw new Refused('you did not type DEPLOY PRODUCTION.');
    } finally { terminal.close(); }
  }

  const copy = mkdtempSync(path.join(tmpdir(), 'flowboard-deploy-')); let added = false;
  try {
    console.log('\nBuilding a clean copy...');
    git('worktree', 'add', '--detach', copy, commit); added = true;
    run('npm', ['ci', '--no-audit', '--no-fund'], { cwd: copy });
    run('npm', ['run', 'build', '--workspace', '@flowboard/mcp'], { cwd: copy });
    // No address of the API is built in: the website always talks to its own private binding.
    run('npm', ['run', 'build:web'], { cwd: copy, env: { NEXT_EXPORT: 'true', NEXT_TELEMETRY_DISABLED: '1', NEXT_PUBLIC_API_URL: '' } });
    const stage = path.join(copy, 'stage');
    run('node', ['scripts/stage-pages-functions.mjs', 'apps/web', stage], { cwd: copy });
    cpSync(path.join(copy, 'apps/web/out'), path.join(stage, 'out'), { recursive: true });
    cpSync(path.join(copy, 'apps/web', target.config), path.join(stage, 'wrangler.jsonc'));
    if (!flags.has('--website-only')) { console.log('Deploying the API...'); wrangler(['deploy', ...target.env], { cwd: path.join(copy, 'apps/api') }); }
    console.log('Deploying the website...');
    run(path.join(copy, 'node_modules/.bin/wrangler'), ['pages', 'deploy', 'out', '--project-name', target.pages, '--branch', 'main', '--commit-hash', commit], { cwd: stage });
  } finally {
    if (added) git('worktree', 'remove', '--force', copy); else if (existsSync(copy)) rmSync(copy, { recursive: true, force: true });
  }

  const good = (await Promise.all([answers('/health/ready', 200), answers('/signin', 200), answers('/api/v1/session', 401)])).every(Boolean);
  const after = current();
  console.log(`\n${good ? 'OK: the website, API and database answer.' : 'CHECK: something did not answer as expected. Consider going back.'}\nNow live API ${after.worker}\n         website ${after.pages}\n\nTo go back: first the website (Cloudflare > Workers & Pages > ${target.pages} > Deployments > ${before.pages} > Rollback),\nthen the API: cd apps/api && npx wrangler rollback ${before.worker} ${target.env.join(' ')}`);
  if (!good) process.exitCode = 1;
}

await main().catch((error) => { console.error(`\nStopped: ${error instanceof Refused ? error.message : error?.message ?? 'unknown problem'}`); process.exitCode = 1; });
