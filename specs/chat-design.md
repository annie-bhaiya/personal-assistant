# Chat interaction design

**Audience and task.** One owner moves between asking a question, finding evidence and acting on it. Use the familiar ChatGPT arrangement of conversation history, a reading column and a persistent composer. Carry through the dashboard’s Manrope typography, ink-blue navigation and indigo focus treatment. Give the answer and the action’s actual effect the most visual weight.

## New chat and inherited history

**New chat shows all earlier messages inline**, as requested. Place New chat above a list of conversations grouped by date. Opening an existing conversation resumes its own timeline. Starting a new one shows the owner’s entire retained history up to that instant, followed by a dated “New chat” divider and the composer. Group earlier messages by original conversation title with a link to the original. Render their text expanded. Keep scroll anchored at the divider on entry, with “Jump to earlier messages” available. No additional approval dialog is needed for navigation. The explicit New chat control opens the view; persist its thread on the first submitted message.

- Store conversations, messages and a monotonic message sequence in the existing owner-local SQLite database. At creation, capture a history high-water mark. Render earlier original messages once in global sequence order, then the new conversation’s turns. Copies, recursive histories and duplicate inherited turns would distort “the second result.” Keep message IDs and original evidence links stable.
- A different conversation updated later keeps its later messages in that conversation. Starting another chat captures a new high-water mark. Simultaneous tabs use transactional ordering. Reload restores the selected conversation, history boundary and scroll anchor. Load older messages in anchored, accessible batches so thousands of earlier turns stay reachable.
- Complete retained history is available for reference resolution. Build each model prompt from recent turns, earlier thread summaries and retrieved original turns within the model budget. Search all eligible earlier turns when the owner says “the proposal we discussed on Tuesday.” Resolve exact quotes, ordinals and cited facts against original messages. A summary alone cannot supply a recipient, current record version or authorization.
- Retain safe text, source IDs and receipt summaries. Strip verification secrets, private verification URLs, OAuth state and raw provider credentials before any persistence, including user-pasted secrets identified by the private flow. Render an inherited private card as “Private verification result” with a fresh eligible lookup. Expired previews render as historical receipts or expired actions. Source links and document excerpts remain subject to current authorization. Apply removal/redaction to original and inherited views, summaries and search indexes together.

## Layout and visual hierarchy

| Surface | Desktop | Narrow screen |
| --- | --- | --- |
| Navigation | Existing dashboard rail, then a collapsible conversation sidebar about 240 px wide. New chat stays at the top and current conversation has a labeled selected state. | Keep the dashboard’s mobile navigation. A History button opens a drawer with New chat and the same list. Return focus to History on close. |
| Transcript | One centered column of about 70 characters. User messages have a subtle neutral surface. Assistant prose sits directly on the page. Use short source labels after the claims they support. | One column, wrapping long addresses and titles. Open source details in a sheet with a Back control that preserves reading position. |
| Composer | Dock a multiline field at the bottom with Send, a tool picker and source choices Auto, Web and Documents. Enter sends, Shift+Enter inserts a line. Show Stop during generation. | Keep controls above the software keyboard. Collapse tool and source choices into a labeled menu. Maintain at least 44 px touch targets. |
| Action and evidence cards | Show only relevant fields, the source or destination, and the verb the owner is approving. Source chips expand to an excerpt with a page anchor or public URL. | Stack label/value pairs. Keep the primary action and Cancel within the viewport. Allow full draft and recipient inspection before Send. |

Use the existing paper, canvas, ink, line, accent and focus tokens. Use text labels for Read, Pending approval, Queued, Submitted and Uncertain. Reserve alert color for a consequence or failure. Keep normal messages at 16 px with comfortable line spacing. Use 14 px for source metadata. On initial empty history, focus the composer and show “Ask a question or choose a tool.” For a new chat with inherited history, show the divider in place of the first-run prompt.

## Forms that open only when needed

Use the per-action dialog mapping in the [registry](chat.md). Ask once for all unresolved required fields for the current step. Keep resolved scope in a short contextual line, allow changes via Edit, and preserve user input after validation errors. Keep optional fields collapsed. An ordinary question opens no form.

| Form | Controls | Example |
| --- | --- | --- |
| Choice | Searchable labeled choices with distinguishing details such as mailbox, time or sender | “Which Maya?” shows each matching name and exact email address. |
| Scope | Show only missing query, source, account, date, duration or filter controls | “Find 45 minutes next week” already supplies duration and dates. Ask for a required time window if none is established. |
| Editor | Typed fields appropriate to the operation, with inline validation | For an event with a known start and missing end, ask for end time. |
| Compose | Missing content fields, resolved address chips and available attachment choices | A request to save a draft can omit recipients. A request to send it must resolve recipients and show them in the final preview. |
| Destination | Root or repository selector and relative path or branch field | Reuse a uniquely selected repository and ask only for a missing branch. |

Display the form inline on wide screens or as a focused sheet on small screens. After resolution, read-only actions run immediately. Writes always show an inline confirmation with their specific verb, such as “Save proposal”, “Trash 8 messages” or “Send email”. For edits, show old and new values. For bulk actions, bind the visible count and membership. For a new proposal, saving and approving execution are distinct writes. Cancel closes the current interaction. A later edit invalidates its confirmation.

## Acceptance walkthrough

1. At 360 px and desktop width, open New chat after two existing conversations. See both histories inline, once each. Follow an old source and return to the same position.
2. “Explain Bcc” gives an answer with no tool UI. “Find the deadline in my handbook” returns page citations with no confirmation. With two equally plausible handbooks and an explicit single-document request, show a Choice field inside the Scope form.
3. “Email Maya the deadline” resolves the cited date, asks only for ambiguous inputs, shows the exact draft and requires explicit Send. Switching conversations cannot reuse an old confirmation.
4. Keyboard-only users can start a chat, select a source, correct an invalid field, cancel a sheet and inspect citations. Restore focus to the trigger, announce status changes once, respect reduced motion, and preserve the composer text after offline, timeout or provider errors.
5. Distinguish zero hits, partial results and an unavailable source. Offer retry for failed reads. Show uncertain writes with their receipt and recovery instructions.

Design references are the [dashboard specification](../frontend/specs/dashboard.md) and [existing visual tokens](../frontend/src/style.css).
