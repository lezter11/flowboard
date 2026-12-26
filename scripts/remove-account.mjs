#!/usr/bin/env node
// Removes one person's account after they asked for it. Run it yourself:
//   node scripts/remove-account.mjs production db.PROJECT.supabase.co
// It shows what will happen first and changes nothing until you type the address again.
import { accountSummary, removeAccount, RemovalRefused } from './lib/account-removal.mjs';
import { prompt } from './lib/hidden-prompt.mjs';
import { explain, openDatabase, validTarget } from './lib/open-database.mjs';

process.noDeprecation = true;
const [target, host] = process.argv.slice(2);
if (!validTarget(target, host)) { console.error('Use: node scripts/remove-account.mjs production db.PROJECT.supabase.co'); process.exit(2); }
const terminal = prompt(); let client;
try {
  client = await openDatabase(target, host, terminal.ask);
  const email = await terminal.ask('Email address of the account to remove: ');
  const about = await accountSummary(client, email);
  console.log(`\nThis account is in ${about.projects} project(s), is assigned to ${about.cards} card(s) and wrote ${about.comments} comment(s).`);
  if (about.owned.length) throw new RemovalRefused(`this person still owns projects: ${about.owned.map((item) => item.name).join(', ')}. Agree with them what happens to those first.`);
  console.log('Removing it signs them out everywhere, ends their tokens and connected apps, and takes them off projects and cards.\nTheir comments and history stay, shown as "Deleted person". This cannot be undone.');
  if ((await terminal.ask('\nType the email address again to remove it: ')).toLowerCase() !== email.toLowerCase()) throw new RemovalRefused('the addresses did not match.');
  await removeAccount(client, email);
  console.log('\nOK: the account was removed.\nStill to check by hand: their name inside comments other people wrote, and older backups.');
} catch (error) {
  console.error(`\nStopped: ${error instanceof RemovalRefused ? error.message : explain(error)}\nNothing was changed.`); process.exitCode = 1;
} finally { terminal.close(); await client?.end().catch(() => {}); }
