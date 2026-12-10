# Frontend development

- `index.html` defines the page and app shell.
- `src/` contains the dashboard logic, styles, and bundled visual assets.
- `public/` contains static files copied directly into the build output.
- `dist/` is the generated build output. Run `npm run build` to regenerate it.

The app uses a same-origin API. Vite dev and preview proxy `/api/*`, `/health`, and `/oauth/*` to `http://127.0.0.1:3000` by default. Override the upstream with the `BACKEND_ORIGIN` environment variable if the native backend uses a different port. Restart Vite after changing that variable. Keep the OAuth redirect URLs aligned with the backend’s configured `PUBLIC_BASE_URL`.

Run `npm test` and `npm run build` from `frontend/`. To check a UI change in a browser, run the backend, navigate between Calendar, Review, and Connections, and test the affected view at desktop and narrow widths. For deployment checks, open `/dashboard/` through the Compose gateway and verify a dashboard API request.
