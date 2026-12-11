import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
const root = fileURLToPath(new URL("../", import.meta.url));
const resolve = createRequire(import.meta.url).resolve;

function launch(args) {
  const child = spawn(process.execPath, args, { cwd: root, stdio: "inherit" });
  const stop = () => child.kill("SIGTERM");
  const interrupt = () => child.kill("SIGINT");
  process.once("SIGTERM", stop);
  process.once("SIGINT", interrupt);
  child.once("close", () => {
    process.off("SIGTERM", stop);
    process.off("SIGINT", interrupt);
  });
  child.once("error", (error) => {
    console.error(
      "Could not launch the local backend:",
      error.code || error.message,
    );
    process.exitCode = 1;
  });
  child.once("exit", (code, signal) => {
    process.exitCode = code ?? (signal === "SIGINT" ? 130 : 1);
  });
}

function fail(message) {
  console.error(message);
  process.exitCode = 1;
}

if (!["start", "dev", "assistant", "assistant:dev"].includes(mode)) {
  fail("Use npm start, npm run dev, npm run assistant, or npm run assistant:dev.");
} else if (Number(process.versions.node.split(".")[0]) < 24) {
  fail(
    "Personal Assistant requires Node.js 24 or newer. Current version: " +
      process.version,
  );
} else if (mode === "start") {
  const compiler = join(root, "node_modules/typescript/bin/tsc");
  const entry = join(root, "dist/index.js");
  if (existsSync(compiler)) {
    const build = spawnSync(process.execPath, [compiler], {
      cwd: root,
      stdio: "inherit",
    });
    if (build.error || build.status !== 0) {
      fail("The backend build failed. Fix the errors above before starting.");
    } else {
      launch([entry]);
    }
  } else if (existsSync(entry)) {
    launch([entry]);
  } else {
    fail(
      "Backend build is missing. Run npm ci and npm run build from backend/ before starting.",
    );
  }
} else {
  let cli;
  try {
    cli = resolve("tsx/cli");
  } catch {
    fail("Development dependencies are missing. Run npm ci from backend/.");
  }
  if (cli) {
    launch(
      mode === "assistant"
        ? [cli, "src/ollama-service.ts"]
        : [cli, "watch", mode === "dev" ? "src/index.ts" : "src/ollama-service.ts"],
    );
  }
}
