/** The newest finished run of the "ci.yml" checks for this commit decides. No run, or a running one, is a refusal. */
export function checksVerdict(runs, commit) {
  const mine = runs.filter((item) => item.headSha === commit).sort((a, b) => b.databaseId - a.databaseId);
  if (!mine.length) return 'GitHub has not checked this commit. Push it and wait.';
  if (mine[0].status !== 'completed') return 'GitHub is still checking this commit.';
  return mine[0].conclusion === 'success' ? null : `GitHub's checks did not pass on this commit (${mine[0].conclusion}).`;
}
