# Project context

The project began with a photographed weekly mess menu and grew into a local calendar, mailbox polling, and proposal-review application. The dashboard brings calendar events, invitations, and meals together in Asia/Kolkata. Google and Microsoft app registrations provide OAuth consent for the configured mailboxes.

Mailboxes and owner context belong to local configuration. Check `GET /api/accounts` for the actual connection state. Keep primary calendars read-only and publish approved events or meals into the separate Personal Assistant calendar for the configured destination account.

The weekly meal transcription lives in `src/meals.ts`. Review changes against the menu source before changing its wording. See the [sync and review specification](../specs/sync-and-review.md) for meal timing, publication, and review behavior.

Recurring invitations and exceptions stay in review. An already-scheduled primary calendar event may also appear as an invitation-derived item. Plain-text mail extraction relies on explicit evidence in the source, and rescans of large mailboxes can take time.
