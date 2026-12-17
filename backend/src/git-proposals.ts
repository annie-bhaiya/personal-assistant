import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { gitPaths, ProposalError } from "./policy.js";

function git(directory: string, ...args: string[]) {
  try {
    return execFileSync(
      "git",
      ["-c", "commit.gpgSign=false", "-C", directory, ...args],
      {
        encoding: "utf8",
        timeout: 5000,
        stdio: ["ignore", "pipe", "ignore"],
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: "0",
          GIT_TERMINAL_PROMPT: "0",
        },
      },
    ).trim();
  } catch {
    throw new ProposalError(
      "Git could not verify the configured local repository",
    );
  }
}

export function gitSnapshot(repo: string) {
  const directory = realpathSync(gitPaths[repo]);
  if (
    git(directory, "rev-parse", "--is-inside-work-tree", "--show-prefix") !==
    "true"
  )
    throw new ProposalError("The configured path must be the repository root");
  const parent = git(directory, "rev-parse", "HEAD");
  const tree = git(directory, "write-tree");
  if (git(directory, "rev-parse", "HEAD^{tree}") === tree)
    throw new ProposalError(
      "Stage the intended changes in the local Git index before approving",
    );
  return {
    directory,
    parent,
    tree,
    paths: git(directory, "diff", "--cached", "--name-only").split("\n"),
  };
}

export function stageCommit(
  repo: string,
  branch: string,
  summary: string,
  id: string,
  approved: ReturnType<typeof gitSnapshot>,
) {
  const ref = "refs/heads/" + branch;
  const directory = realpathSync(gitPaths[repo]);
  if (directory !== approved.directory)
    throw new ProposalError("The configured repository changed after approval");
  const heads = git(
    directory,
    "for-each-ref",
    "--format=%(objectname) %(refname)",
    ref,
  ).split("\n");
  const existing = heads
    .find((line) => line.endsWith(" " + ref))
    ?.split(" ")[0];
  if (existing) {
    if (
      git(directory, "show", "-s", "--format=%B", existing).endsWith(
        "Assistant-Proposal: " + id,
      )
    )
      return existing;
    throw new ProposalError("The proposed branch already exists");
  }
  const current = gitSnapshot(repo);
  if (current.tree !== approved.tree || current.parent !== approved.parent)
    throw new ProposalError("The staged changes changed after approval");
  const commit = git(
    directory,
    "commit-tree",
    approved.tree,
    "-p",
    approved.parent,
    "-m",
    summary + "\n\nAssistant-Proposal: " + id,
  );
  git(directory, "update-ref", ref, commit, "0".repeat(commit.length));
  return commit;
}
