import { readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileRoots, gitPaths, githubRepos } from "./policy.js";
import type { Domain } from "./agent-types.js";

type Snapshot = {
  expires: number;
  folders: { root: string; directories: string[] }[];
  repositories: { repo: string; branches: string[] }[];
};
let cache: Snapshot | undefined;

export function workspaceContext(domain: Domain) {
  if (domain !== "local_file" && domain !== "github") return {};
  if (!cache || cache.expires < Date.now()) {
    cache = {
      expires: Date.now() + 60_000,
      folders: Object.entries(fileRoots).map(([root, path]) => {
        let directories: string[] = [];
        try {
          directories = readdirSync(path, { withFileTypes: true })
            .filter(
              (item) =>
                item.isDirectory() &&
                !item.name.startsWith(".") &&
                item.name !== "node_modules",
            )
            .slice(0, 20)
            .map((item) => item.name);
        } catch (error) {
          if (!(error instanceof Error)) throw error;
        }
        return { root, directories };
      }),
      repositories: [...githubRepos].map((repo) => {
        let branches: string[] = [];
        if (Object.hasOwn(gitPaths, repo)) {
          try {
            branches = execFileSync(
              "git",
              [
                "-C",
                gitPaths[repo],
                "for-each-ref",
                "--count=20",
                "--format=%(refname:short)",
                "refs/heads",
              ],
              {
                encoding: "utf8",
                timeout: 2200,
                stdio: ["ignore", "pipe", "ignore"],
              },
            )
              .trim()
              .split("\n")
              .filter(Boolean);
          } catch (error) {
            if (!(error instanceof Error)) throw error;
          }
        }
        return { repo, branches };
      }),
    };
  }
  return domain === "github"
    ? { repositories: cache.repositories }
    : { fileRoots: cache.folders };
}
