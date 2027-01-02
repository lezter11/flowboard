# GitHub pull requests on cards (GIT-01)

Status, 29 December 2026: works with a real repository on UAT. One pull request was opened, closed, reopened and merged; the card linked, moved to In review and then Done, and Undo moved it back. A message without the right secret was refused. Not on production.

## What it does

Claude can read the key from create, search, get and list-my-cards results. Create also suggests a `branchName` when the key is available. Put the key in the branch name or pull request title so Flowboard can link the card.

GitHub tells Flowboard when a pull request changes. If the pull request names a card, the card shows it.

Example: the card "Fix login" has the key `WEB-101`. You name your branch `web-101-fix-login`. When you open the pull request, the card shows it as Open. When you merge it, the card shows Merged and its assignees get an inbox alert.

Flowboard never calls GitHub and holds no GitHub token. It only listens.

## Turn it on (operator)

1. Deploy the API and the website. Before the next step the feature says "not ready" and everything else works as before.
2. Run migration 0033 in the usual way. No second deploy is needed.
3. No new Worker secret is needed. The API uses `CURSOR_SECRET` and `APP_ORIGIN`, which it already has.

## Connect a project (Owner or Project Manager)

You need admin access to the repository, or to be an owner of the GitHub organization.

1. In Flowboard, open Settings → Project → GitHub. List the repositories to accept, or leave the list empty. Choose Connect GitHub.
2. Copy the secret now. It is shown once and stays on screen until you hide it or leave the page.
3. In GitHub, open the repository, then Settings → Webhooks → Add webhook. For every repository of an organization, use the organization's Settings → Webhooks instead.
4. Payload URL: paste the webhook address.
5. Content type: `application/json`.
6. Secret: paste the secret.
7. Choose "Let me select individual events". Tick Pull requests and untick everything else.
8. Keep Active ticked and choose Add webhook.

GitHub sends a test message at once. In Flowboard, "Last message" then says that GitHub reached it.

**To link a pull request**, put the card key in the branch name, title or description. "Copy branch name" in the card menu gives a branch name that works.

## With Claude

**Every pull request, without asking each time:** Settings → Integrations → "Claude, GitHub and Flowboard together" has a setup prompt. Give it to Claude Code once in each repository. It saves the rules in that repository's Claude instructions, so later sessions follow them too. Run it again after renaming the project or board.

**One piece of work:** a Claude that can work on your code, such as Claude Code, can do the whole round. Settings → Integrations has the prompt "Build it and open a pull request".

1. Claude creates the card, or finds a matching one. Flowboard answers with its key and a branch name, for example `WEB-101` and `web-101-fix-login`.
2. Claude builds the change on that branch and opens the pull request.
3. GitHub tells Flowboard, and the card moves to the column chosen for opened. After the merge it moves to the column chosen for merged.

Claude does not move the card itself. Moves are off until a manager turns them on: Board options → Pull request moves. People can still edit, move or undo everything.

## When something is wrong

In GitHub, open the webhook and choose Recent deliveries.

| GitHub shows | Meaning | What to do |
|---|---|---|
| 401 | The secret does not match, or the project was disconnected | Make a new secret in Flowboard. In GitHub choose Edit next to the webhook, paste it and choose Update webhook |
| 400 | Wrong content type | Set it to `application/json` |
| 429 or 503 | Flowboard was busy; nothing was saved | Choose Redeliver |
| 200, but nothing on the card | No open card was named, the repository is not on the list, or the project or board is archived | Read "Last message" in Flowboard, fix the cause and choose Redeliver |

GitHub does not repeat a failed delivery by itself. You can redeliver one by hand for 3 days.

## Good to know

- Everyone who can open a card sees the titles of its pull requests, private repositories included.
- Pull requests from forks of **public** repositories are ignored. Anyone on GitHub can open one, and it could name any card. One that was already on a card, because the repository was private then, keeps its state up to date but cannot reach more cards.
- In Activity, the person filter leaves out what GitHub reported. The API still names the person who connected the project as `actorId` on those rows.
- The person who made the secret has seen it. If they stop managing the project, Settings suggests a new secret.
- A disconnect keeps the pull requests already on cards. Delete the webhook in GitHub too.
- Cards can move by themselves, if a manager turns it on for a board: Board options → Pull request moves. It is off by default. One column for opened, one for merged. Cards only move forward, a merge waits until no other linked pull request is open, and the card offers Undo.

## Why the secret is made this way

GitHub signs each message with the secret itself, so Flowboard must be able to get the original back. A one-way hash, as used for passwords, cannot check the signature.

| Option | Good | Bad |
|---|---|---|
| Store it as plain text | Simple | A copy of the database is enough to forge messages |
| Encrypt it with a key from `CURSOR_SECRET` | A database copy alone is useless | Extra code for encryption; also breaks when `CURSOR_SECRET` changes |
| **Calculate it when needed (chosen)** | Nothing secret is stored, only a random value that is useless alone | Breaks when `CURSOR_SECRET` changes |
| A new Worker secret | Not tied to `CURSOR_SECRET` | The owner has one more secret to set and protect |

The secret is HMAC-SHA256 of the connection id and 32 random bytes, keyed with a key made from `CURSOR_SECRET` for this purpose only.

**If `CURSOR_SECRET` changes**, all GitHub secrets stop working at once. Flowboard notices, because it stores a short fingerprint of the key, and shows "GitHub needs a new secret". Each project then makes a new one and pastes it into GitHub. Someone who has both the database and `CURSOR_SECRET` can calculate every secret, so change `CURSOR_SECRET` if both leak.

## How a message is checked

1. Before any database work, the body is limited to 1 MiB and at most about 300 messages a minute are accepted for one webhook address from one sender. All of GitHub sends from the same few addresses, so the count is kept for each webhook address: noise sent to another address does not block yours. After the signature check, one connection may send 300 pull request messages a minute.
2. Events other than ping and pull_request are answered without reading the database.
3. The signature is checked over the exact bytes, in constant time, before the text is parsed. A wrong address, wrong secret or changed body all get the same answer.
4. Each message that reached a card is applied once. GitHub's delivery id is not part of the signature, so a hash of the signed body is remembered as well. A message that was ignored or failed is not remembered, so Redeliver works after the cause is gone.
5. An older message never replaces newer facts, and a merge is final. GitHub's times have whole seconds. In the same second as a close, only GitHub's own "reopened" message opens the pull request again.
6. The link shown to people is built by Flowboard and always points to github.com.
7. Receipt, link, history and alerts are saved together or not at all. If someone changes the same board at that moment, Flowboard tries again up to three times within about 3 seconds, and then answers 503.

Receipts, old disconnected connections and pull requests that no card names are deleted after 30 days. Permanently deleting a card deletes its pull request data at once.

## Known limits

- If GitHub's messages arrive in the wrong order, a card key that was already taken out can still leave a link: nothing is remembered about a pull request that named no card. The next change to the pull request corrects it.
- If a pull request is closed and reopened within the same second, and those two messages arrive in the wrong order, the card shows the wrong one of the two until the next change. GitHub's message has nothing that tells them apart.
- Someone who invents a new webhook address for every message is not stopped by the first limit. Each such message costs at most two small reads and is refused.
- The first limit is approximate, because Cloudflare counts in each location separately.

## Rollback

- **One project:** choose Disconnect.
- **The release:** deploy the previous Worker and website. Migration 0033 only adds tables and one trigger, so older code runs on it. GitHub's messages get 404 until the new version is back.
- **The data:** only if the feature is given up for good, and after a backup. This deletes all pull request links and cannot be undone.

```sql
BEGIN;
DROP TRIGGER clear_purged_card_pull_requests ON cards;
DROP FUNCTION clear_purged_card_pull_requests();
DROP TABLE card_pull_requests, github_pull_requests, github_webhook_deliveries, project_github_connections;
DELETE FROM schema_migrations WHERE version = '0033';
COMMIT;
```

The API then goes back to "not ready" by itself.

## Sources

GitHub Docs, read 26 December 2026: [creating webhooks](https://docs.github.com/en/webhooks/using-webhooks/creating-webhooks), [validating deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries), [events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads), [best practices](https://docs.github.com/en/webhooks/using-webhooks/best-practices-for-using-webhooks), [redelivering](https://docs.github.com/en/webhooks/testing-and-troubleshooting-webhooks/redelivering-webhooks).
