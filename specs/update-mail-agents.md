# Incoming-mail agent updates

**Status:** Planned backend work for Gmail and Outlook. The existing pipeline already routes mail to typed specialists, retrieves same-mailbox context and stages proposals for Review. Two changes drive this rollout. Each specialist needs to show which words in the current message support its action, and a failed specialist must be able to resume without rerunning a sibling that already finished. [Current pipeline](../backend/docs/agent-pipeline.md) · [RAG implementation plan](../docs/RAG-impl.md) · [Harness implementation plan](../docs/harness-impl.md)

## Changes in delivery order

| Work item | Required change | Implementation starting points |
| --- | --- | --- |
| 1. Measure the current pipeline | Capture per-domain proposal outcomes, retrieval Recall@5 and latency on synthetic or owner-redacted Gmail and Outlook fixtures. Record stage duration, attempts and stop reason with opaque IDs. Keep addresses, message bodies, secrets and prompts out of traces. | [Pipeline](../backend/src/pipeline.ts), [agent tests](../backend/tests/agent.test.ts) |
| 2. Version the mail index | Key sources by mailbox and message ID. Give each revision stable locators for current-turn paragraphs and eligible attachment spans. Keep quoted history distinct. Build new lexical and embedding generations alongside the active one, backfill at low priority, and switch atomically. Keep lexical retrieval available during embedding outages and historical citation IDs usable in Review. | [Mail normalization](../backend/src/mail-context.ts), [storage schema](../backend/src/agent-schema.ts), [retrieval](../backend/src/rag.ts) |
| 3. Deliver scoped evidence | Filter historical candidates by mailbox and received time before ranking. Reserve room for the current source, then add up to five historical passages plus relevant live targets and feedback. Label each item by role and revision. Trial local reranking against the existing hybrid baseline. Key caches by scope, revision, effective time and model generation, and evict revoked evidence. | [Retrieval and live context](../backend/src/rag.ts), [workspace context](../backend/src/workspace-context.ts), [proposal policy](../backend/src/policy.ts) |
| 4. Checkpoint each specialist | Persist one analysis run per mailbox, message, content revision and pipeline version. Record selected domains and evidence references. Commit each domain outcome together with its proposals or flags in one SQLite transaction. Resume only unfinished retryable stages. Use the planned limits of three retrieval queries, two concurrent specialists and an initial three attempts per transiently failing stage. | [Orchestration](../backend/src/pipeline.ts), [model client](../backend/src/agent-client.ts), [worker lanes](../backend/src/sync.ts) |
| 5. Revalidate at approval and execution | Validate the operation, exact current-source quote, cited evidence and target. Keep edited proposals pending. Enqueue an approved effect once and recheck grants, destination and target version at execution. Persist remote execution intent before dispatch. If the provider outcome is uncertain, surface that state and stop automatic replay. | [Policy](../backend/src/policy.ts), [review and enqueue](../backend/src/proposals.ts), [executors](../backend/src/executors.ts) |

Unattended analysis uses the triggering mail, eligible attachments and authorized same-mailbox context. Public web research, global document search and inherited Chat history belong to the interactive Chat path. A previous message can identify which meeting the sender means. The current message must supply the evidence that the sender wants it moved.

## Specialist acceptance criteria

| Path | What the updated agent must establish |
| --- | --- |
| Calendar | Bind the current scheduling request to a writable, same-mailbox event. Surface conflicts and preserve recurring-invitation review. Track local execution and subsequent publication separately. |
| Tasks | Ground creation in a current ask. For completion, resolve one open same-mailbox task. Ambiguous matches cannot produce an executable completion. |
| Reply drafts | Verify an eligible individual sender and a personal request in the current body. Approval creates a provider draft. Sending is a separate owner action in Chat. |
| Local files | Bind the exact eligible attachment or supported note text to an allowlisted root and relative destination. Recheck attachment and destination at execution. |
| GitHub | Bind the current issue request to an allowed repository, or the local commit to its approved staged snapshot. A changed index invalidates the approved commit target. |
| Organization account actions | Record a scoped organization flag with the available identifier evidence. The flag is informational. |
| Verification, invitations and Mail sorter | Keep OTPs and verification links on the private deterministic path and out of retrieval and model input. Preserve ICS parsing, sorter review decisions and queued Trash operations across retries and rescans. |

## Release checks

- **Partial failure.** Feed a message that requests a calendar change and an attachment save. Let the calendar proposal commit, then time out file inference and restart the backend. Only the file specialist should resume. Review should contain one proposal for each supported request and execution should still await approval.
- **Evidence isolation.** Include a future reply, an identically named task in another mailbox, and an old quoted request. Require zero out-of-scope passages, invalid citation IDs or verification secrets. Compare mail Recall@5 and proposal target correctness with the held-out baseline before enabling a new reader.
- **Recovery.** Replay a duplicate delivery, a rescan after dismissal, a model outage, a rejected refresh token and an ambiguous remote draft result. Check that review decisions survive, affected provider jobs wait for reconnect, and replay creates no duplicate external effects.
- **Rollout.** Run the backend build and tests on a disposable database. Enable the new reader and checkpoints by domain, compare queue age and latency with the baseline, and retain the previous compatible reader for rollback. Drain or reconcile in-flight external writes before changing executors. Preserve provider cursors, approvals and publication records. [Backend commands](../backend/package.json) · [Sync and review contract](../backend/specs/sync-and-review.md)
