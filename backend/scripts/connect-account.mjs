import { loadLocalEnv, localApiUrl, localFetch } from "./local-api.mjs";

const email = process.argv[2];
if (!email) {
  console.error("Usage: npm run connect -- your@email.com");
  process.exit(1);
}
try {
  const response = await localFetch(
    localApiUrl(
      loadLocalEnv(),
      `/api/accounts/${encodeURIComponent(email)}/connect`,
    ),
    {
      method: "POST",
    },
  );
  if (!response.ok)
    throw new Error(
      `Connection request failed (${response.status}); check the server logs`,
    );
  const data = await response.json();
  console.log("Open this URL in your browser on this computer and sign in:");
  console.log(data.url);
} catch (error) {
  console.error(error instanceof Error ? error.message : "Connection failed");
  console.error(
    "Start the backend with npm run dev in another terminal first.",
  );
  process.exitCode = 1;
}
