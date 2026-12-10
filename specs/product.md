# Personal Assistant product specification

The Personal Assistant is a private dashboard for one owner. It combines primary Google Calendar events, invitations found in Gmail and Outlook, and the campus mess menu. It also presents suggestions extracted from email for the owner to review.

## User workflow

- Open the calendar on the current week in Asia/Kolkata. Inspect event details and their sources, browse other weeks, and use a single-day agenda on a narrow screen.
- In Review, inspect evidence and conflicts for proposed actions. The owner can approve, edit, or dismiss a proposal. An edit keeps approval pending.
- In Connections, connect configured mailboxes and see polling, model readiness, and retry status.
- Use the separate Personal Assistant Google Calendar to see the approved schedule. Copies omit attendees and use `sendUpdates=none`. Primary calendar data is read-only.

## Operating requirements

- Bind browser, API, and OAuth entry points to the host loopback interface. Connect Google and Microsoft accounts through OAuth browser consent and poll their APIs. Polling defaults to 60 seconds.
- Keep models, the durable SQLite database, and account-token encryption keys local. Treat email content as untrusted data and require explicit approval for model proposals.
- Keep the dashboard's requests on the same origin as the dashboard. It must work without provider access for static assets and should report connection or service failures through the dashboard.
- Retain the review, sync, and publication rules in the [backend specification](../backend/specs/sync-and-review.md) and the navigation and presentation rules in the [dashboard specification](../frontend/specs/dashboard.md).
