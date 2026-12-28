#!/usr/bin/env node
// Removes one person's account after they asked for it. Run it yourself:
//   node scripts/remove-account.mjs production db.PROJECT.supabase.co
// It shows what will happen first and changes nothing until you type the address again.
import { checkOwner, accountSummary, removeAccount, RemovalRefused } from './lib/account-removal.mjs';
import { prompt } from './lib/hidden-prompt.mjs';
import { explain, openDatabase, validTarget } from './lib/open-database.mjs';

process.noDeprecation = true;
const [target, host, ...flags] = process.argv.slice(2);
const suspend = flags.includes('--suspend');
const apply = flags.includes('--apply');
if (flags.some(flag => !['--suspend', '--apply', '--dry-run'].includes(flag)) ||
    (apply && flags.includes('--dry-run'))) {
  console.error('Use --suspend, --dry-run or --apply.');
  process.exit(2);
}
if (!validTarget(target, host)) { console.error('Use: node scripts/remove-account.mjs production db.PROJECT.supabase.co'); process.exit(2); }
const terminal = prompt(); let client;
try {
  client = await openDatabase(target, host, terminal.ask);
  const email = await terminal.ask('Email address of the account to remove: ');
  const about = await accountSummary(client, email);
  console.log(`\nThis account is in ${about.projects} project(s), is assigned to ${about.cards} card(s) and wrote ${about.comments} comment(s).`);
  console.log(suspend ? 'Suspend and keep their name and history.' : 'Remove permanently and show their history as Deleted person.');
  console.log('Sign out everywhere, end tokens and connected apps, remove memberships and assignments.');
  for (const hook of about.hooks) console.log('Disconnect GitHub and replace the webhook in', hook.name, hook.project_id, hook.id);
  for (const hook of about.otherHooks) console.log('Warning: GitHub connection left active (another manager set the current secret; webhook activity still names this creator until reconnected):', hook.name, hook.project_id, hook.id);
  if (about.samples.length) console.log(`Note: ${about.samples.length} sample project(s) will not block this.`);
  let successor;
  if (about.owned.length) {
    for (const project of about.owned) console.log('Transfer ownership:', project.name, project.id, project.archived ? '(archived)' : '');
    const address = (await terminal.ask('New owner email (must manage all listed projects): ')).trim();
    const replacement = await accountSummary(client, address);
    successor = {id: replacement.id, email: address};
    await checkOwner(client, about, successor);
    console.log('New owner of the listed workspaces:', address);
  }
  if (!apply) {
    console.log('Dry run complete. Nothing changed.');
  } else {
    const verb = suspend ? 'suspend' : 'remove';
    if ((await terminal.ask(`Type the email address again to ${verb} this account: `)).toLowerCase() !== email.toLowerCase()) throw new RemovalRefused('the addresses did not match.');
    await removeAccount(client, email, {suspend, successor, preview: about});
    console.log(suspend ? 'Account suspended.' : 'Account removed. Check names inside comments and older backups.');
  }
} catch (error) {
  console.error(`\nStopped: ${error instanceof RemovalRefused ? error.message : explain(error)}\nNothing was changed.`); process.exitCode = 1;
} finally { terminal.close(); await client?.end().catch(() => {}); }
