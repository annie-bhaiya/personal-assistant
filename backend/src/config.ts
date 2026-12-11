import "dotenv/config";
import { z } from "zod";
const email = z.string().trim().toLowerCase().pipe(z.email());
const accountList = z
  .string()
  .transform((value) =>
    value
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  )
  .pipe(z.array(email))
  .transform((values) => [...new Set(values)]);

const settings = z
  .object({
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    HOST: z.enum(["127.0.0.1", "::1", "0.0.0.0"]).default("127.0.0.1"),
    POLL_INTERVAL_SECONDS: z.coerce
      .number()
      .int()
      .min(30)
      .max(86400)
      .default(60),
    PUBLIC_BASE_URL: z
      .string()
      .url()
      .refine((value) => {
        if (!URL.canParse(value)) return false;
        const url = new URL(value);
        return (
          url.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
          url.pathname === "/" &&
          !url.search &&
          !url.hash &&
          !url.username &&
          !url.password &&
          !value.endsWith("/")
        );
      }, "Use a local HTTP origin without a trailing slash, such as http://localhost:3000")
      .default("http://localhost:3000"),
    TOKEN_ENCRYPTION_KEY: z.string().regex(/^[a-fA-F0-9]{64}$/),
    DATABASE_PATH: z.string().default("./data/assistant.sqlite"),
    GOOGLE_CLIENT_ID: z.string().default(""),
    GOOGLE_CLIENT_SECRET: z.string().default(""),
    INITIAL_SYNC_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    MICROSOFT_CLIENT_ID: z.string().default(""),
    MICROSOFT_CLIENT_SECRET: z.string().default(""),
    MICROSOFT_TENANT: z
      .string()
      .regex(/^[a-zA-Z0-9.-]+$/)
      .default("common"),
    GOOGLE_ACCOUNTS: accountList.prefault(""),
    MICROSOFT_ACCOUNTS: accountList.prefault(""),
    GOOGLE_TARGET_ACCOUNT: z.union([email, z.literal("")]).default(""),
    GMAIL_ALLOW_PERMANENT_DELETE: z.enum(["0", "1"]).default("0"),
    OLLAMA_SERVICE_PORT: z.coerce
      .number()
      .int()
      .min(1)
      .max(65535)
      .default(3001),
    OLLAMA_SERVICE_URL: z
      .string()
      .transform((value, ctx) => {
        if (!value) return undefined;
        const url = URL.parse(value);
        if (
          !url ||
          url.protocol !== "http:" ||
          !["127.0.0.1", "localhost", "[::1]", "extractor"].includes(
            url.hostname,
          ) ||
          url.pathname !== "/" ||
          url.search ||
          url.hash ||
          url.username ||
          url.password
        ) {
          ctx.addIssue({
            code: "custom",
            message: "Use a local extractor HTTP origin",
          });
          return z.NEVER;
        }
        return url.origin;
      })
      .optional(),
    OLLAMA_SERVICE_KEY: z.union([z.string().min(32), z.literal("")]).optional(),
    ALLOWED_FILE_ROOTS: z.string().default(""),
    ALLOWED_GITHUB_REPOS: z.string().default(""),
    GITHUB_LOCAL_REPOS: z.string().default(""),
    AGENT_GITHUB_TOKEN: z.string().default(""),
    AGENT_REPLY_DRAFTS: z.enum(["0", "1"]).default("0"),
  })
  .superRefine((values, ctx) => {
    if (
      values.MICROSOFT_ACCOUNTS.some((account) =>
        values.GOOGLE_ACCOUNTS.includes(account),
      )
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["MICROSOFT_ACCOUNTS"],
        message: "Assign each account to one provider",
      });
    }
    if (
      values.GOOGLE_TARGET_ACCOUNT &&
      !values.GOOGLE_ACCOUNTS.includes(values.GOOGLE_TARGET_ACCOUNT)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["GOOGLE_TARGET_ACCOUNT"],
        message: "Choose an account in GOOGLE_ACCOUNTS",
      });
    }
  })
  .safeParse(process.env);
if (!settings.success) {
  const fields = [
    ...new Set(settings.error.issues.map((issue) => issue.path.join("."))),
  ];
  throw new Error(
    `Invalid backend settings: ${fields.join(", ")}. Check backend/.env or the process environment.`,
  );
}
export const config = settings.data;
export const accountProviders = new Map<string, "google" | "microsoft">([
  ...config.GOOGLE_ACCOUNTS.map((account) => [account, "google"] as const),
  ...config.MICROSOFT_ACCOUNTS.map(
    (account) => [account, "microsoft"] as const,
  ),
]);
export const extractorOrigin =
  config.OLLAMA_SERVICE_URL ?? `http://127.0.0.1:${config.OLLAMA_SERVICE_PORT}`;
