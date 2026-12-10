# Frontend instructions

Read the [dashboard specification](specs/dashboard.md) and [API contract](../backend/specs/api.md) before changing user flows or API calls.

- Keep the dashboard and its static assets here. Preserve the calendar, review, and connections routes, including existing hash links.
- Use relative same-origin URLs for API calls. Coordinate any route or response changes with the backend and update the affected docs.
- Keep credentials and private local data on the backend. Render email and model text as data and preserve the explicit approval step for proposals.
- Preserve Asia/Kolkata calendar behavior, keyboard interaction, and the narrow-screen agenda.
- Run `npm test` and `npm run build` in this directory. For UI changes, verify the affected views against a running backend.
