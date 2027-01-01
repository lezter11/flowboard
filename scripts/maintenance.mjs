#!/usr/bin/env node
// Closes the production website behind a full-screen maintenance page, or puts the same website back.
//   node scripts/maintenance.mjs preview CURRENT   shows the screen on a separate UAT address; closes nothing
//   node scripts/maintenance.mjs on CURRENT [--check]
//   node scripts/maintenance.mjs off CURRENT [--check]
// CURRENT is the folder the live website was deployed from (out/, functions/, wrangler.jsonc). Open tabs keep getting its
// files, and "off" deploys it again. After a release nothing is needed: deploying the new website removes the screen.
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const SITE = 'https://flowboard-app.pages.dev';
const [action, folder] = process.argv.slice(2); const checkOnly = process.argv.includes('--check');
const stop = (message) => { console.error(`Stopped: ${message} Nothing was changed.`); process.exit(1); };
if (!['preview', 'on', 'off'].includes(action) || !folder) { console.error('Use: node scripts/maintenance.mjs preview|on|off FOLDER [--check]'); process.exit(2); }
const current = path.resolve(folder);
const scripts = (html) => [...new Set(html.match(/\/_next\/static\/[^"'\\ )]+\.js/g) ?? [])].sort().join();

async function look() {
  const response = await fetch(`${SITE}/signin`, { headers: { accept: 'text/html' }, signal: AbortSignal.timeout(15_000) });
  return { closed: response.headers.get('x-flowboard-maintenance') === 'on', scripts: scripts(await response.text()) };
}
function deploy(directory, project, branch) {
  const result = spawnSync(path.join(root, 'node_modules/.bin/wrangler'), ['pages', 'deploy', 'out', '--project-name', project, '--branch', branch, '--commit-dirty=true'], { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (result.status !== 0) throw new Error(`The upload failed.\n${String(result.stderr).trim().split('\n').slice(-5).join('\n')}`);
  return result.stdout.match(/https:\/\/\S+\.pages\.dev/g) ?? [];
}

const now = action === 'preview' ? null : await look();
// Never put an older website over a newer one.
const same = now && now.scripts === scripts(readFileSync(path.join(current, 'out/signin.html'), 'utf8'));
if (action === 'on' && now.closed) stop('the screen is already on.');
if (action === 'on' && !same) stop('the live website is not the one in that folder.');
if (action === 'off' && !now.closed) stop('the screen is not on.');
if (checkOnly) { console.log(`Ready to turn the maintenance screen ${action}. Nothing was changed.`); process.exit(0); }

async function main(stage) {
  if (action === 'off') {
    cpSync(current, stage, { recursive: true });
    writeFileSync(path.join(stage, 'out/release-status.json'), '{"active":false}\n');
  } else {
    const web = path.join(root, 'apps/web');
    mkdirSync(path.join(stage, 'out/_next'), { recursive: true }); mkdirSync(path.join(stage, 'functions')); mkdirSync(path.join(stage, 'out/maintenance'));
    cpSync(path.join(current, 'out/_next/static'), path.join(stage, 'out/_next/static'), { recursive: true });
    for (const name of ['favicon.svg', 'apple-touch-icon.png', 'email']) cpSync(path.join(web, 'public', name), path.join(stage, 'out', name), { recursive: true });
    for (const weight of [400, 700]) cpSync(path.join(root, `node_modules/@fontsource/ibm-plex-sans/files/ibm-plex-sans-latin-${weight}-normal.woff2`), path.join(stage, `out/maintenance/plex-${weight}.woff2`));
    cpSync(path.join(web, 'maintenance/_middleware.js'), path.join(stage, 'functions/_middleware.js'));
    writeFileSync(path.join(stage, 'functions/page.js'), `export default ${JSON.stringify(readFileSync(path.join(web, 'maintenance/page.html'), 'utf8'))};\n`);
    const target = action === 'preview' ? { name: 'flowboard-app-uat', service: 'flowboard-api-uat' } : { name: 'flowboard-app', service: 'flowboard-api' };
    writeFileSync(path.join(stage, 'wrangler.jsonc'), JSON.stringify({ name: target.name, pages_build_output_dir: './out', compatibility_date: '2026-10-19', services: [{ binding: 'API', service: target.service }] }));
  }
  if (process.env.FLOWBOARD_STAGE_ONLY) { cpSync(stage, process.env.FLOWBOARD_STAGE_ONLY, { recursive: true }); return; }
  const urls = deploy(stage, action === 'preview' ? 'flowboard-app-uat' : 'flowboard-app', action === 'preview' ? 'maintenance-preview' : 'main');
  if (action === 'preview') { console.log(`Look at: ${urls.at(-1) ?? 'the address in Cloudflare'}`); return; }
  const want = action === 'on';
  // The new version is not everywhere at once, so ask for the same answer several times in a row.
  let right = 0;
  for (let tries = 0; tries < 40 && right < 5; tries += 1) { right = (await look().catch(() => ({}))).closed === want ? right + 1 : 0; await new Promise((resolve) => setTimeout(resolve, 2000)); }
  const api = (await fetch(`${SITE}/api/v1/session`)).status;
  const good = right === 5 && api === (want ? 503 : 401);
  console.log(good ? `OK: the maintenance screen is ${action}. ${want ? 'Nobody can open or change anything.' : 'The previous website is back.'}` : `CHECK: the website did not answer as expected (page checks ${right} of 5, API ${api}).`);
  process.exitCode = good ? 0 : 1;
}
const stage = mkdtempSync(path.join(tmpdir(), 'flowboard-maintenance-'));
await main(stage).catch((error) => { console.error(error.message); process.exitCode = 1; }).finally(() => rmSync(stage, { recursive: true, force: true }));
