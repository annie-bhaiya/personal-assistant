import { config, extractorOrigin } from "./config.js";
import { setting } from "./store.js";

export const generationModelSetting = "ollama:generation-model";

export function extractorModelHeaders() {
  const model = setting(generationModelSetting);
  return model ? { "X-Ollama-Model": model } : undefined;
}

export async function agentRequest(path: string, body: unknown) {
  const response = await fetch(new URL(path, extractorOrigin), {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(150000),
    headers: {
      "Content-Type": "application/json",
      Authorization: "Bearer " + config.OLLAMA_SERVICE_KEY,
      ...extractorModelHeaders(),
    },
    body: JSON.stringify(body),
  });
  if (!response.ok)
    throw new Error("Local agent " + path + " returned " + response.status);
  return response.json();
}
