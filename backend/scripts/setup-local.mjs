import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const target = resolve(root, ".env");
const template = readFileSync(resolve(root, ".env.example"), "utf8");
const existing = existsSync(target) ? readFileSync(target, "utf8") : template;
const values = dotenv.parse(existing);
let content = existing;
function put(key, value) {
  const pattern = new RegExp(`^${key}=.*$`, "m");
  const line = `${key}=${JSON.stringify(value)}`;
  content = pattern.test(content)
    ? content.replace(pattern, () => line)
    : `${content.trimEnd()}\n${line}\n`;
}
// Preserve credentials and encryption keys on every rerun.
if (
  !values.TOKEN_ENCRYPTION_KEY ||
  values.TOKEN_ENCRYPTION_KEY.startsWith("replace-")
)
  put("TOKEN_ENCRYPTION_KEY", randomBytes(32).toString("hex"));
if (!values.OLLAMA_SERVICE_KEY)
  put("OLLAMA_SERVICE_KEY", randomBytes(32).toString("hex"));
if (!values.HOST) put("HOST", "127.0.0.1");
if (!values.PUBLIC_BASE_URL)
  put("PUBLIC_BASE_URL", `http://localhost:${values.PORT || "3000"}`);
if (!values.POLL_INTERVAL_SECONDS) put("POLL_INTERVAL_SECONDS", "60");
writeFileSync(target, content.endsWith("\n") ? content : `${content}\n`, {
  mode: 0o600,
});
mkdirSync(
  dirname(resolve(root, values.DATABASE_PATH || "./data/assistant.sqlite")),
  { recursive: true },
);
console.log(
  "Local .env is ready; existing OAuth credentials and keys were preserved.",
);
console.log(
  "Register the localhost OAuth callbacks using docs/oauth.md, then run npm run dev.",
);
