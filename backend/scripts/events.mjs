import { DateTime } from "luxon";
import { loadLocalEnv, localApiUrl, localFetch } from "./local-api.mjs";

try {
  const url = localApiUrl(loadLocalEnv(), "/api/events");
  const args = process.argv.slice(2);
  if (args.length !== 0 && args.length !== 2)
    throw new Error(
      "Usage: npm run events [-- FROM_ISO TO_ISO]. Omit dates for the next seven days.",
    );
  const today = DateTime.now().setZone("Asia/Kolkata").startOf("day");
  const from = args[0] || today.toISO();
  const to = args[1] || today.plus({ days: 7 }).toISO();
  url.search = new URLSearchParams({ from, to }).toString();
  const response = await localFetch(url);
  const data = await response.json();
  if (!response.ok)
    throw new Error(data.error || `Request failed (${response.status})`);
  console.log(JSON.stringify(data, null, 2));
} catch (error) {
  console.error(
    error instanceof Error ? error.message : "Could not load events.",
  );
  process.exitCode = 1;
}
