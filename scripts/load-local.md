# Local board, search and inbox comparison

Run from the checkout root with installed workspace dependencies, Node 24 and
PostgreSQL 17+ server tools (`initdb`, `postgres`, `pg_ctl`) on PATH, including
the pg_trgm extension files. Use a non-root account with database settings unset.
Every run starts its own disposable PostgreSQL cluster under the working directory
with TCP disabled. It migrates, seeds, warms the adapters and removes the cluster
on exit. It rejects connection arguments and PostgreSQL environment overrides.

These commands compare the pre-change revision to the working checkout using the
same script and installed packages. The baseline directory is created inside this
checkout. Keep paths short enough for a Unix socket (about 100 bytes total).

```sh
node --test scripts/load-local.test.mjs
base=$(mktemp -d "$PWD/.before-XXXXXX")
git archive d4d9885 apps/api/src database/migrations package.json | tar -x -C "$base"
mkdir "$base/scripts"
cp scripts/load-local.mjs "$base/scripts/"
ln -s "$PWD/node_modules" "$base/node_modules"
(cd "$base" && node scripts/load-local.mjs)
node scripts/load-local.mjs
(cd "$base" && node scripts/load-local.mjs --combined)
node scripts/load-local.mjs --combined
```

500 project members share 10 boards with 20,000 cards, 40,000 comments,
20,000 image records, 20,000 assignments and 40 inbox rows per person.
Every 30 ms one person reads a shared board (three boards with `--combined`),
their inbox and a search result. This models the 15-second active polling cycle
plus an assumed one search per user per cycle. Search mixes a two-character term,
a less common title and a description match.

Compare successes and completed requests per second with the offered 33.3/s per
surface (100 snapshots/s combined). p95ms means 95% of successful reads finished
within that many milliseconds of their scheduled start, including pool queues.
A draining queue extends the run and lowers throughput. Any error fails the run.
These are local adapter timings with a 12-connection pool. HTTP, browser cache,
authentication, board lists, pins, and hosted infrastructure are outside this test.
