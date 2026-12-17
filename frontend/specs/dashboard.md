# Dashboard specification

The Calendar view opens on the current Monday-to-Sunday week in Asia/Kolkata. The calendar uses a light canvas, an ink-blue navigation rail, and ruled columns. Indigo indicates navigation and selected dates. Primary calendar events, invitations, approved email events, and meals have distinct, labeled source treatments.

## Views

Review includes the Mail sorter. Each uncertain inbox message shows its sender, subject, and excerpt with Keep and Trash actions. Remove all queues the displayed messages for Trash after confirmation.

| View | Behavior |
| --- | --- |
| Calendar | Show the weekly schedule and a compact review queue. On narrow screens, use a week selector and single-day agenda. Allow date navigation and event inspection. |
| Review | Show proposed actions, supporting evidence, conflicts, and the local task list. Provide approve, edit, and dismiss actions. Legacy invitations and text suggestions keep their calendar review actions. |
| Connections | Show configured mailboxes, Ollama readiness, the active model, polling status, and recent sync activity. Allow the owner to switch between installed chat models or Automatic, manage mailbox consent, and request a sync. |

The browser uses hash links for the views and for review-item deep links. Keep those links working under the deployed dashboard URL. Deliver static assets with the dashboard and use same-origin API paths for reads and mutations. Show load and mutation failures in the relevant view.

Active navigation, form fields, and interactive controls must remain usable with keyboard navigation. Identify event sources and states with text or accessible labels in addition to color.

See the [product specification](../../specs/product.md) and the [API contract](../../backend/specs/api.md).

## Chat

Open `#chat` for a local conversation. New chat inherits earlier original messages through a fixed sequence boundary. History opens the original conversation. Use Enter to send or Shift+Enter for a newline. The Tools picker uses the backend registry and remains usable when free-text inference fails. Web submits public search wording and Documents searches configured local collections.

Auto can answer meal and event questions from the mess menu and synced calendar. Expand the source below an answer to see the underlying record and available controls. Equally ranked calendar matches stay visible for selection.

Review the exact preview before each write. Saving a proposal leaves it in Review. Approval queues execution. Sending a tracked mailbox draft always has a separate confirmation. A private verification card requires a fresh lookup. Inherited previews are inactive.
