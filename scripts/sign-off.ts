// The Developer Certificate of Origin (https://developercertificate.org): each commit carries a
// `Signed-off-by:` trailer from its author, added with `git commit -s`. Checked on every PR by
// check-ai-attribution.ts.

type Commit = {
  author: { login: string } | null;
  parents: unknown[];
  commit: { message: string; author: { email: string } };
};

/**
 * Whether `commit`, as GitHub's API returns it, lacks its author's sign-off. Merge commits (such
 * as GitHub's Update branch) and commits by bots are exempt.
 */
export function lacksSignOff({ author, parents, commit }: Commit): boolean {
  if (parents.length > 1 || author?.login.endsWith("[bot]")) return false;
  const email = commit.author.email.toLowerCase();
  return !commit.message
    .split(/\r?\n/)
    .some(
      (line) => /^signed-off-by: .*<(.+)>\s*$/i.exec(line.trim())?.[1]?.toLowerCase() === email,
    );
}
