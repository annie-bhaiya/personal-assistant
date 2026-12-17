import { z } from "zod";

export const domains = [
  "calendar",
  "todo",
  "local_file",
  "github",
  "reply",
  "otp",
  "account_action",
] as const;
export const domainSchema = z.enum(domains);
export type Domain = z.infer<typeof domainSchema>;
export const routerSchema = z
  .object({
    reasoning: z.string().max(600),
    injection_suspected: z.boolean(),
    urgency: z.enum(["low", "medium", "high"]),
    actions: z.array(domainSchema).max(domains.length),
    retrieval_queries: z.array(z.string().min(1).max(160)).max(3),
  })
  .strict();

const identifier = z.string().min(1).max(350);
const title = z.string().trim().min(1).max(200);
const datetime = z
  .string()
  .regex(
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  );
const details = z.string().max(10000);
const evidence = z.string().min(3).max(1000);
const citations = z.array(identifier).max(12);
const shared = { evidence, citations };
const calendarFields = {
  title,
  start: datetime,
  end: datetime,
  all_day: z.boolean(),
  location: z.string().max(300).nullable(),
  ...shared,
};
export const operations = {
  calendar: z.discriminatedUnion("action_type", [
    z.object({ action_type: z.literal("CREATE"), ...calendarFields }).strict(),
    z
      .object({
        action_type: z.literal("UPDATE"),
        target_event_id: identifier,
        ...calendarFields,
      })
      .strict(),
    z
      .object({
        action_type: z.literal("CANCEL"),
        target_event_id: identifier,
        ...shared,
      })
      .strict(),
  ]),
  todo: z.discriminatedUnion("action_type", [
    z
      .object({
        action_type: z.literal("CREATE"),
        title,
        due_at: datetime.nullable(),
        priority: z.enum(["low", "medium", "high"]),
        project_tag: z.string().max(100).nullable(),
        ...shared,
      })
      .strict(),
    z
      .object({
        action_type: z.literal("COMPLETE"),
        todo_id: identifier,
        ...shared,
      })
      .strict(),
    z
      .object({
        action_type: z.literal("REOPEN"),
        todo_id: identifier,
        ...shared,
      })
      .strict(),
    z
      .object({
        action_type: z.literal("UPDATE_TASK"),
        todo_id: identifier,
        title,
        due_at: datetime.nullable(),
        priority: z.enum(["low", "medium", "high"]),
        project_tag: z.string().max(100).nullable(),
        ...shared,
      })
      .strict(),
  ]),
  local_file: z
    .object({
      action_type: z.literal("SAVE_FILE"),
      relative_path: z.string().min(1).max(350),
      root: z.string().min(1).max(100),
      source_attachment: identifier.nullable(),
      markdown_content: details.nullable(),
      ...shared,
    })
    .strict(),
  github: z.discriminatedUnion("action_type", [
    z
      .object({
        action_type: z.literal("CREATE_ISSUE"),
        repo: identifier,
        title,
        summary: details,
        ...shared,
      })
      .strict(),
    z
      .object({
        action_type: z.literal("STAGE_COMMIT"),
        repo: identifier,
        branch: identifier,
        summary: title,
        ...shared,
      })
      .strict(),
  ]),
  reply: z
    .object({
      action_type: z.literal("DRAFT_REPLY"),
      to: z.email(),
      subject: title,
      body_markdown: details.min(1),
      purpose: z.enum(["personal_connection", "personal_follow_up"]),
      ...shared,
    })
    .strict(),
  otp: z.object({ action_type: z.literal("FLAG_OTP"), ...shared }).strict(),
  account_action: z
    .object({
      action_type: z.literal("FLAG_ACCOUNT_ACTION"),
      account_identifier: z.string().trim().min(1).max(200).nullable(),
      ...shared,
    })
    .strict(),
};
export type Operation = z.infer<(typeof operations)[Domain]>;
// Reopening and editing tasks are owner actions and cannot be proposed by mail.
export function mailOperation(domain: Domain) {
  return domain === "todo"
    ? z.discriminatedUnion("action_type", [
        operations.todo.options[0],
        operations.todo.options[1],
      ])
    : operations[domain];
}
export const specialistSchema = (domain: Domain) =>
  z
    .object({
      _verification: z.string().max(1000),
      operations: z.array(mailOperation(domain)).max(10),
    })
    .strict();
export const agentInput = z.object({
  stage: z.union([z.literal("router"), domainSchema]),
  now: datetime,
  receivedAt: datetime,
  profile: z.array(z.string().max(500)).max(3),
  email: z.object({
    subject: z.string().max(500),
    body: z.string().max(16000),
    attachments: z
      .array(
        z.object({
          id: identifier,
          name: z.string().max(260),
          text: z.string().max(4000),
        }),
      )
      .max(8),
  }),
  context: z.record(z.string(), z.unknown()),
});
export type AgentInput = z.infer<typeof agentInput>;

export function matchesEvidence(evidence: string, parts: string[]) {
  return (
    evidence.trim().length >= 3 && parts.some((part) => part.includes(evidence))
  );
}
