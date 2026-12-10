# Personal Assistant frontend

The dashboard is a browser-native JavaScript and CSS app built with Vite. It shows the calendar, review queue, and connections.

Run these commands from this directory with Node.js 24 or later.

```sh
npm ci
npm run dev
```

Open [the dev dashboard](http://127.0.0.1:5173/). Start the [backend](../backend/README.md) separately. Vite forwards dashboard requests to the backend, which defaults to `http://127.0.0.1:3000`.

```sh
npm test
npm run build
npm run preview
```

The build writes to `dist/`. Preview serves the built dashboard at [port 4173](http://127.0.0.1:4173/) and uses the same backend proxy configuration. For the full application in containers, follow the [root README](../README.md).

See [frontend development](docs/development.md) and the [dashboard specification](specs/dashboard.md).
