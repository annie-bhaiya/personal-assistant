import { z } from "zod";

const catalog = z.object({
  models: z.array(
    z.object({
      name: z.string().min(1).max(200),
      digest: z.string().optional(),
      size: z.number().optional(),
      details: z.object({ parameter_size: z.string().optional() }).optional(),
      capabilities: z.array(z.string()).optional(),
      remote_host: z.string().optional(),
    }),
  ),
});
const capabilities = z.object({
  capabilities: z.array(z.string()),
  remote_host: z.string().optional(),
});
const cloudTag = /(?:^|[:-])cloud(?:$|[/:.-])/i;
const inspected = new Map<string, boolean>();

function parameterCount(value?: string) {
  const match = value?.match(/^([\d.]+)\s*([KMBT])$/i);
  return match
    ? Number(match[1]) * 1000 ** ("KMBT".indexOf(match[2].toUpperCase()) + 1)
    : 0;
}

export async function generationModels(origin: URL) {
  const response = await fetch(new URL("/api/tags", origin), {
    redirect: "error",
    signal: AbortSignal.timeout(2500),
  });
  if (!response.ok) throw new Error("Ollama model list unavailable");
  const { models } = catalog.parse(await response.json());
  const candidates = models.filter(
    (model) => !cloudTag.test(model.name) && !model.remote_host,
  );
  const eligible = await Promise.all(
    candidates.map(async (model) => {
      if (model.capabilities) return model.capabilities.includes("completion");
      const key = model.digest && model.name + ":" + model.digest;
      if (key && inspected.has(key)) return inspected.get(key);
      const detail = await fetch(new URL("/api/show", origin), {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(2500),
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: model.name }),
      });
      if (detail.status === 404) return false;
      if (!detail.ok) throw new Error("Ollama model details unavailable");
      const shown = capabilities.parse(await detail.json());
      const available =
        !shown.remote_host && shown.capabilities.includes("completion");
      if (key) inspected.set(key, available);
      return available;
    }),
  );
  return candidates
    .filter((_, index) => eligible[index])
    .sort(
      (a, b) =>
        parameterCount(b.details?.parameter_size) -
          parameterCount(a.details?.parameter_size) ||
        (b.size ?? 0) - (a.size ?? 0) ||
        a.name.localeCompare(b.name),
    )
    .map(({ name }) => name);
}

export function selectGenerationModel(models: string[], preferred?: string) {
  return preferred && models.includes(preferred) ? preferred : models[0];
}
