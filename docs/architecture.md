# Architecture

```mermaid
flowchart LR
    Browser --> Gateway["Frontend gateway"]
    Dashboard["Frontend static build"] --> Gateway
    Gateway --> Backend["Backend API, OAuth and polling"]
    Backend --> SQLite["SQLite state"]
    Backend --> Providers["Google APIs and Microsoft Graph"]
    Backend --> Extractor["Local extraction service"]
    Extractor --> Ollama["Local Ollama"]
```

The frontend serves the dashboard and sends same-origin requests to `/api/*`. In Compose, the gateway also forwards `/health` and `/oauth/*` to the backend. In native development, Vite proxies these paths, and the backend receives the registered OAuth callbacks directly at `localhost:3000`.

The backend polls providers, queues durable jobs, and owns storage and policy decisions. The separate extractor calls local Ollama when configured. Provider credentials and SQLite stay in the backend. Only the frontend gateway publishes a host port in Compose. Each service communicates with its dependencies on the Compose network.

| Location | Responsibility |
| --- | --- |
| [`frontend/`](../frontend/README.md) | Dashboard source, static build, and frontend image |
| [`backend/`](../backend/README.md) | API, OAuth, SQLite, sync, and extraction service |
| [`compose.yaml`](../compose.yaml) | Service wiring, host port, and persistence |
| [`specs/`](../specs/product.md) | Product behavior across services |

Read the [backend architecture](../backend/docs/architecture.md) for sync, review, publication, and storage details.
