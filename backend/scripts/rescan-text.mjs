import { loadLocalEnv, localApiUrl, localFetch } from "./local-api.mjs";

try {
  const response = await localFetch(
    localApiUrl(loadLocalEnv(), "/api/rescan-text"),
    {
      method: "POST",
    },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
