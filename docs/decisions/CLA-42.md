# CLA-42: what the release audit of 2 January 2027 changed

## Lists that were read again for nothing
My work and Activity had no change token, so every check (every 15 seconds to 1 minute on a visible tab) read every loaded page again. Measured: 15 statements for one page of My work, 43 for three pages.

`GET /changes` now accepts `feeds=tasks,activity` and returns one token for each. Only the screens that show those lists ask for them, so other screens pay nothing. The website reads a list again when its token moves, when the day changes in the list's time zone, or after 10 minutes.

- **Good:** an unchanged check is one statement. On 20,000 cards the token adds 1 to 4 ms.
- **Cost:** the activity token looks at the newest 20 rows a person may see in each project. A change to an older row shows within 10 minutes.
- **Access:** the tokens use the same access rules as the lists. Work on a board someone cannot open does not move their token, also when a card they once saw was moved there. Losing access moves it at once.
- **Alternative not taken:** reading only the first page again. A change on page two would stay hidden.

Either part can be newer. The older website does not ask for the new tokens. An older API refuses the unknown `feeds` parameter; the website then asks again without it, reads these lists each time as before, and tries the tokens again after ten minutes. Still release the API first: against an older API, searching by card ID finds only cards that mention the ID.

## Search by card ID
The server now finds `WEB-101` itself, through the card-number index, and puts that card first. Before, the website read up to eight pages of boards and could still miss the card. Search cursors made before this release are refused, and the search starts again. `%` and `_` in a search are ordinary text.

## Activity names the card
Project and workspace Activity return the card's ID, title and board, but only while the card is active on the board the row was recorded for. The permission to read that board was already checked for the row, so a card that later moved to a hidden board stays unnamed.

## Activity filters
Person and change are chosen by name from the rows loaded so far in the open list. Typing a raw person ID is gone. To filter by someone further back, load more first.

## The setup prompt
Claude Code follows saved rules by reading them. Nothing enforces them: two sessions working on the same thing at the same moment can still create two cards. In a public repository the rules go only in `CLAUDE.local.md`, which Git ignores, so project and board names are never committed. Card keys still show in branch names and titles, so the prompt asks first. It stops when it finds rules in any other file, or more than one set.

## Localhost
The deployed Worker no longer trusts pages from `localhost`. Local development still does.

## Checks on GitHub
The server tests run in three parts beside the rest. One long job had reached its 30-minute limit.
