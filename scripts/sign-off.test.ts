import { describe, expect, it } from "vitest";
import { lacksSignOff } from "./sign-off.ts";

const author = { name: "Ada Lovelace", email: "ada@example.com" };
const commit = (message: string, parents = 1, who = author) => ({
  author: { login: "ada" },
  parents: Array.from({ length: parents }, () => ({})),
  commit: { message, author: who },
});

describe("lacksSignOff", () => {
  it("accepts a sign-off by the commit's author", () => {
    expect(lacksSignOff(commit("fix: a\n\nSigned-off-by: Ada Lovelace <ada@example.com>"))).toBe(
      false,
    );
  });

  it("matches the email without regard to case", () => {
    expect(lacksSignOff(commit("fix: a\n\nSigned-off-by: Ada <ADA@Example.com>"))).toBe(false);
  });

  it("rejects a commit with no sign-off", () => {
    expect(lacksSignOff(commit("fix: a"))).toBe(true);
  });

  it("rejects a sign-off by someone else", () => {
    expect(lacksSignOff(commit("fix: a\n\nSigned-off-by: Bob <bob@example.com>"))).toBe(true);
  });

  it("rejects a sign-off mentioned in the text rather than as a trailer line", () => {
    expect(lacksSignOff(commit("fix: drop Signed-off-by: Ada <ada@example.com> parsing"))).toBe(
      true,
    );
  });

  it("skips merge commits, such as GitHub's Update branch", () => {
    expect(lacksSignOff(commit("Merge branch 'main' into fix", 2))).toBe(false);
  });

  it("skips commits by bots", () => {
    expect(
      lacksSignOff({ ...commit("chore: release 1.7.0"), author: { login: "github-actions[bot]" } }),
    ).toBe(false);
  });
});
