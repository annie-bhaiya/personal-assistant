# RAG implementation plan for Chat and incoming mail

**Proposed outcome.** Build one local retrieval service with two evidence policies. Chat can answer from an authorized collection, an explicitly requested public search, or structured app records. Incoming mail can use same-mailbox history to interpret a request, but a proposed action must still quote evidence in the current message or its eligible attachment. A similar old request can help identify a task. It cannot establish that the sender asked to complete it today.

This plan translates the guide’s indexing and inference phases into changes to the existing backend. The harness owns routing, approvals and execution. Retrieval supplies evidence and coverage. [RAG guide](help/RAG.md) · [Chat retrieval contract](../specs/chat-retrieval.md) · [Harness implementation](harness-impl.md)

## Starting point

The mail path already indexes current-turn body text in approximately 2,000-character chunks with 200-character overlap. It combines scoped FTS5/BM25 and cosine-distance results, takes up to 15 per list, applies reciprocal rank and time decay, and gives specialists five excerpts. It adds thread history, entities, live targets and domain-specific review feedback. Embedding failure falls back to lexical search. The current model-change path clears the two vector tables, and a body already indexed under its message ID is skipped. These are the migration points for revision-aware indexing and resumable backfill. Web and document Chat search are planned adapters. [Retrieval code](../backend/src/rag.ts) · [Mail orchestration](../backend/src/pipeline.ts) · [Chat action contracts](../specs/chat.md)

## Evidence inventory and boundaries

| Corpus | Indexing unit and locator | Permitted use |
| --- | --- | --- |
| Gmail and Outlook messages | Mailbox, internal message ID, thread ID, current-turn paragraph span, received time and revision. Keep quoted history separate. Eligible attachment text carries attachment ID and span. | Mail specialists can retrieve earlier evidence in the same account through the triggering message’s timestamp. Chat mail lookup also requires a resolved mailbox. |
| Entities, feedback, calendar, tasks and manifests | Retain typed entity, feedback, event, task and allowlisted destination IDs. Read current status and version at lookup. | Feedback is a preference example. Availability, open tasks, file roots and repositories are structured constraints. Use SQL and policy checks for exact counts, status and destinations. |
| Owner documents | Configured read collection, opaque document ID, content hash and page or heading/paragraph. Start with text PDF, Markdown and plain text. | Chat searches authorized collections. Mail actions may use text attached to the triggering message. Unattended mail does not search the owner’s global document collections. |
| Public pages | Canonical HTTPS URL, title, publisher, publication time when known, fetch time, revision and section. | Chat public research only. Use public query terms supplied by the owner. A private term needed for a public search triggers a request for public wording. |
| Earlier chats | Original conversation and message IDs, sequence and owner scope. Index redacted text and preserve links to the original turn. | New chats can display earlier messages inline and retrieve original turns behind summaries. Prior answers, approvals and expired previews are historical context. |
| Verification and protected data | Exclude OTPs, confirmation URLs, OAuth tokens, credentials and protected app files before parsing, indexing, caching or prompting. | Use the existing private verification read path. Deterministic invitation parsing, sorter decisions and verification expiry retain their existing ownership. |

## Offline ingestion

1. **Add revisioned storage.** Extend the backend schema with logical sources, immutable revisions, chunks, embedding generations and indexing jobs. Key each source by owner, source kind, scope and native ID. A chunk records revision, ordinal, exact text offsets, parent locator, parser/chunker versions and a contextual header. Retain the authoritative source separately from parsed text so re-embedding can reuse parsed passages. For local files use a source reference and hash. Keep existing encrypted attachment handling and existing mail IDs.
2. **Parse by source.** Reuse MIME parsing, thread linkage and the current-turn boundary. Preserve sender attribution, attachment boundaries, dates and negation. For PDFs keep page labels, for Markdown keep section hierarchy, and for public HTML extract readable text with headings and table labels. Report unavailable, scanned or unsupported content in coverage. Deduplicate repeated footers and mirrored pages while preserving their locators. Never deduplicate across permission scopes in a way that exposes another owner or mailbox.
3. **Chunk and embed.** Start documents at the Chat spec’s 450 tokens with 60 overlap, respecting page, heading and paragraph boundaries. Compare mail’s current slicing baseline with paragraph-aware chunks of roughly 500 tokens and 10–15% overlap. Preserve short messages whole. Use deterministic headers for context and retain the original passage for quote checks. Batch local embedding calls. Validate count, dimension, finite values and nonzero norm. Version vector tables by model fingerprint, dimension and preprocessing. The current mail index expects 768 dimensions.
4. **Publish safely.** A bounded indexing worker builds a new revision out of view and switches its active pointer transactionally when lexical rows are ready. Track vector coverage separately. Continue lexical reads during embedding outages. On model change build a parallel generation, resume from missing chunk IDs and switch when coverage and evaluation gates pass. Revoke inaccessible or deleted sources immediately and purge their cached material. Make duplicate notifications, interrupted indexing and restart safe through unique revision/job keys.

## Online retrieval

| Stage | Chat | Incoming mail |
| --- | --- | --- |
| Decide and scope | Direct answers use zero product tools. Route evidence questions to web, documents, scoped mail or a structured read. Split mixed queries by source. | Verification exits before inference. After the router and eligibility filters, use up to three queries or the existing subject fallback. Empty domain selection ends action analysis. |
| Generate candidates | For documents start with 20 lexical and 20 vector hits. For web search examine up to ten results and fetch up to five public pages under byte/time limits. Validate public destinations at every redirect. | Start with the current 15+15 per query as the control. Exclude the triggering message from historical matches, constrain by mailbox and received time before ranking. Keep the current message available as primary evidence separately. |
| Fuse and rerank | Fuse on scoped chunk ID using reciprocal rank, preserve exact terms and deduplicate near-identical hits. Trial a bounded local cross-encoder on up to 40 fused passages. | Trial the same reranker after fusion, preserving exact IDs and same-thread priority. Keep time decay for historical mail, compare on long-running threads, and avoid penalizing stable policy documents for age. |
| Assemble context | Use up to eight ranked passages within the active model’s context budget. Add a neighboring passage or parent heading only when needed to explain an excerpt. Enforce permissions again. | Start with five historical passages. Add verified thread context and a small per-domain live bundle. Reserve prompt space for the current message and its source quote before admitting historical examples. |
| Generate and verify | Generate low-temperature claims with backend-issued citation IDs. Verify source/revision membership, quoted spans and supported dates. Report partial coverage, conflict or insufficient evidence explicitly. | Run typed specialists. Check the proposed operation, the exact current-source quote, cited IDs, target version and domain policy. Unverifiable evidence cannot become an actionable proposal. |

Use a local cross-encoder only after a measured improvement on held-out examples within the interactive latency budget. Unavailability falls back to fused results with the retrieval mode recorded. On public fetch failure, answer the supported private part of a mixed request and name the missing public evidence. If generation is unavailable, Chat can display inspected passages; incoming mail remains queued according to the harness retry policy.

### Mail specialist context packs

| Domain | Evidence to include | Decision enforced downstream |
| --- | --- | --- |
| Calendar | Current scheduling language, earlier same-thread corrections, scoped confirmed events and conflicts | Update/cancel requires a writable target in the same mailbox. Preserve invitation recurrence review. |
| Tasks | Current ask, open local task IDs and relevant project aliases | Resolve a completion against one open task. An old completion request is insufficient evidence. |
| Reply | Eligible sender, current personal ask and limited same-thread context | Recipient and eligibility come from the source. A proposal creates a draft only after approval. |
| Local files | Current attachment descriptor or supported note text, allowed root aliases | Check destination and source attachment again at execution. |
| GitHub | Current request, allowed repository and local manifest where applicable | Bind issue destination or staged commit snapshot to the approved proposal. |
| Account actions | Current organization identity and account identifier evidence | Store the scoped organization flag. Verification stays on the deterministic private path. |

**Handoff.** The retrieval service accepts a typed caller, query, resolved scope, effective time, source kinds and token budget. It returns scoped evidence IDs with roles (current source, historical context, live target or feedback), locators, excerpts, revision, rank and coverage. Chat maps this to its existing planned EvidenceResult. Mail adapts it to the current citation list and specialist context. Preserve old citation IDs for historical proposals, even when an old revision becomes unavailable for display.

## Cache and measurement

- Cache query embeddings by scoped query digest and model generation. Cache ranked IDs by scope, filters, query, effective time, active revisions and retrieval version. Cache reranks by candidate revision set and reranker version. Recheck access even on hits.
- Start response caching only for public factual reads, keyed by inspected revisions, freshness, prompt and model. Use the proposed one-hour public page TTL and revalidate time-sensitive claims. Skip final-response caching for proposals, live account state and secret-bearing reads. Static prompt caching is optional when supported locally. Cap each cache and evict revoked material.
- Build a labeled set of at least 100 synthetic or owner-redacted queries split by thread/document family into tuning and holdout sets. Cover both providers, ambiguous task titles, corrected dates, PDF page boundaries, negative evidence, mixed sources, inaccessible records, quoted history and cross-account names. Keep real mailbox contents out of Git.
- Compare current mail retrieval, lexical-only, hybrid, and hybrid plus reranking on identical fixtures. Record Recall@5 for mail, Recall@8 for Chat, MRR, nDCG, p50/p95 stage latency, cache hit rates, index coverage and model calls. Score generation separately for supported claims, citation precision, correct abstention and mail proposal/target correctness. Initial release gates: Chat Recall@8 ≥90%, no mail regression against the held-out baseline, no invalid citation IDs, no cross-scope passages and no verification secrets. Inspect misses before tuning thresholds.

## Delivery and rollback

1. Capture the baseline with synthetic fixtures in the existing backend test harness. Add source/revision adapters and a shadow lexical index. Compare old and new mail results while continuing to serve the old reader.
2. Backfill embeddings in bounded jobs under the single backend process. Roll out domain context packs one at a time. Keep eligibility checks, proposal identity and approval decisions stable.
3. Add document and public web readers behind separate capabilities. Exercise deletion, access revocation, provider outage and local-model fallback. Connect the two read-only Chat tools to the shared evidence contract.
4. Enable reranking and caches independently after the evaluation gates pass. Roll back by selecting the previous compatible reader/index generation. Keep approved proposals, mail cursors and publication records intact. Run the documented backend build and test commands for implementation changes. [Backend package](../backend/package.json)
