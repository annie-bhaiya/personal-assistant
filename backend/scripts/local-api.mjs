import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

export function loadLocalEnv() {
  const env = { ...process.env };
  const path =
    env.DOTENV_CONFIG_PATH ||
    fileURLToPath(new URL("../.env", import.meta.url));
  const { error } = dotenv.config({ path, processEnv: env, quiet: true });
  if (error && error.code !== "ENOENT") throw error;
  return env;
}

export function localApiUrl(env, path) {
  const base = new URL(env.PUBLIC_BASE_URL || "http://localhost:3000");
  if (
    base.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(base.hostname) ||
    base.username ||
    base.password
  )
    throw new Error("Use a local HTTP server for these helpers.");
  // OAuth keeps localhost, but CLI connections use the exact address the server binds.
  if (base.hostname === "localhost") {
    const host = env.HOST || "127.0.0.1";
    if (!["127.0.0.1", "::1", "0.0.0.0"].includes(host))
      throw new Error("Use a local backend bind address.");
    base.hostname = host === "::1" ? "[::1]" : "127.0.0.1";
  }
  return new URL(path, base);
}

export async function localFetch(url, options) {
  try {
    return await fetch(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    });
  } catch (error) {
    const code = error?.cause?.code || error?.name || "connection error";
    throw new Error(
      `Cannot reach the backend at ${url.origin} (${code}). Start it with npm run dev in another terminal and leave it running. If it is already running, check HOST, PORT and PUBLIC_BASE_URL in .env.`,
      { cause: error },
    );
  }
}
