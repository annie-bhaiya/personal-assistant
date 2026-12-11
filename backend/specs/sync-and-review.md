# Sync and review specification

- On startup and every configured interval, queue work for connected accounts. Initial mailbox reads cover a configurable lookback. Subsequent Gmail reads use a stored history cursor. Microsoft Graph uses a separate delta cursor for each discovered folder, including nested folders. Recover expired provider cursors with a recent backfill.
- Read primary Google Calendar events with recurring instances expanded, covering 30 days behind and 90 days ahead. Maintain separate records for primary calendar events and invitation-derived events.
- Parse ICS invitations deterministically. Deduplicate matching invitations across mailboxes using their UID and recurrence ID, reject stale updates by sequence and timestamp, and remove exported copies when invitations are canceled. Recurring invitations, exceptions, and unresolved timezones remain in review.
- Use the meal schedule in `src/meals.ts`, transcribed from the mess menu. In Asia/Kolkata, breakfast runs 07:30–09:30, lunch 12:00–14:00, and dinner 19:30–21:30. Publish the next 30 days of meals as free/transparent events.
- Publish confirmed invitations and approved calendar suggestions into the separate Personal Assistant calendar owned by `GOOGLE_TARGET_ACCOUNT`. Use stable Google event IDs, omit attendees, and set `sendUpdates=none`.
- Require owner approval before executing model proposals. A saved edit leaves the proposal pending. Revalidate policy at execution time. Keep raw email content separate from model instructions and validate proposal evidence, citations, timestamps, and destination constraints.
- Keep retryable jobs durable. Resume after a restart and preserve confirmed or dismissed events during a text rescan. Wait for the extraction service to report model readiness before resetting recent-mail cursors.
- Pause Gmail, Calendar sync, and Calendar publishing for the affected mailbox when Google rejects its refresh token. Resume pending work after successful consent and keep the saved cursors and publication records.

See [backend architecture](../docs/architecture.md) and [email agent and local retrieval](../docs/agent-pipeline.md).
