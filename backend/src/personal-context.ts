import { readFileSync } from "node:fs";
import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import { domainSchema } from "./agent-types.js";

const contextSchema = z.object({
  owner: z
    .object({
      name: z.string().optional(),
      timezone: z.literal("Asia/Kolkata").optional(),
      affiliations: z.array(z.string()).default([]),
    })
    .optional(),
  accounts: z
    .record(
      z.email(),
      z.object({
        persona: z.string(),
        default_bias: z.array(domainSchema),
        rules: z.string(),
      }),
    )
    .default({}),
  entities: z
    .array(
      z.object({
        id: z.string(),
        account: z.email(),
        kind: z.string(),
        name: z.string(),
        aliases: z.array(z.string()),
        summary: z.string(),
      }),
    )
    .default([]),
});

function loadContext() {
  const override = process.env.PERSONAL_CONTEXT_PATH;
  const file =
    override ||
    new URL("../config/personal-context.local.json", import.meta.url);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch (error) {
    if (!override && (error as NodeJS.ErrnoException).code === "ENOENT")
      return contextSchema.parse({});
    throw error;
  }
  try {
    return contextSchema.parse(JSON.parse(text.replace(/^\uFEFF/, "")));
  } catch {
    throw new Error(
      "Invalid personal context JSON. Check the local file against config/personal-context.example.json.",
    );
  }
}

const context = loadContext();
export const ownerAffiliations = context.owner?.affiliations ?? [];

export function profileFor(email: string) {
  const profile = context.accounts[email];
  return profile
    ? [
        profile.persona.slice(0, 500),
        profile.rules.slice(0, 500),
        "Relevant domains: " + profile.default_bias.join(", "),
      ]
    : [];
}

export function seedEntities(db: DatabaseSync) {
  const put = db.prepare(`INSERT INTO entities VALUES(?,?,?,?,?,?)
    ON CONFLICT(entity_id) DO UPDATE SET aliases_json=excluded.aliases_json,summary=excluded.summary`);
  for (const [email, profile] of Object.entries(context.accounts)) {
    put.run(
      "account:" + email,
      email,
      "account",
      email,
      JSON.stringify([email]),
      profile.rules,
    );
  }
  for (const entity of context.entities) {
    put.run(
      entity.id,
      entity.account,
      entity.kind,
      entity.name,
      JSON.stringify(entity.aliases),
      entity.summary,
    );
  }
}
