import { config, extractorOrigin } from "./config.js";
import { db, setting } from "./store.js";

export const generationModelSetting = "ollama:generation-model";
export function extractorModelHeaders() {
  const model = setting(generationModelSetting);
  return model ? { "X-Ollama-Model": model } : undefined;
}

type Lane = "chat" | "mail" | "embedding";
type Waiter = { lane: Lane; start: () => void };
const waiting: Waiter[] = [];
const active = { chat: 0, mail: 0, embedding: 0 };
function drain() {
  const total = active.chat + active.mail + active.embedding;
  if (total >= 3) return;
  // Leave a slot available for each foreground lane under sustained load.
  const next = waiting.findIndex((w) =>
    w.lane === "chat"
      ? active.chat < 2
      : w.lane === "mail"
        ? active.mail < 2
        : total === 0,
  );
  if (next < 0) return;
  const [w] = waiting.splice(next, 1);
  active[w.lane]++;
  w.start();
  drain();
}
function acquire(lane: Lane, signal: AbortSignal) {
  signal.throwIfAborted();
  return new Promise<void>((resolve, reject) => {
    const item = {
      lane,
      start() {
        signal.removeEventListener("abort", abort);
        resolve();
      },
    };
    function abort() {
      const i = waiting.indexOf(item);
      if (i >= 0) waiting.splice(i, 1);
      reject(signal.reason);
    }
    signal.addEventListener("abort", abort, { once: true });
    waiting.push(item);
    drain();
  });
}
export class ModelError extends Error {
  constructor(readonly reason: string) {
    super(reason);
  }
}
export async function agentRequest(
  path: "/agent" | "/chat" | "/embed",
  body: unknown,
  signal = AbortSignal.timeout(150000),
) {
  const lane =
    path === "/agent" ? "mail" : path === "/chat" ? "chat" : "embedding";
  await acquire(lane, signal);
  const started = Date.now();
  let model: string | null = null,
    outcome = "unavailable";
  try {
    const response = await fetch(new URL(path, extractorOrigin), {
      method: "POST",
      redirect: "error",
      signal,
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + config.OLLAMA_SERVICE_KEY,
        ...extractorModelHeaders(),
      },
      body: JSON.stringify(body),
    });
    model = response.headers.get("X-Ollama-Model");
    if (!response.ok) {
      outcome =
        response.status === 503
          ? "model-missing"
          : response.status === 422
            ? "invalid-output"
            : "unavailable";
      throw new ModelError(outcome);
    }
    const value = await response.json();
    outcome = "ok";
    return value;
  } finally {
    active[lane]--;
    drain();
    db.prepare("INSERT INTO inference_activity VALUES(?,?,?,?,?)").run(
      started,
      lane,
      model,
      Date.now() - started,
      signal.aborted ? "interrupted" : outcome,
    );
    db.exec(
      "DELETE FROM inference_activity WHERE rowid<= (SELECT max(rowid)-500 FROM inference_activity)",
    );
  }
}
