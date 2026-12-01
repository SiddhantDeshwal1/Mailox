# mailox-backend

Reserved service directory for the future Mailox core API service (`api.mailox.me`).

## Planned Architecture

- Implements persistent user authentication, account management, email ingestion, and storage backed by `mailox-db`.
- Communicates with `mailox-ai` over private Podman networking for automated hierarchical email classification.
- Replaces the temporary `DemoAuthAdapter` in `services/mailox-web` behind the `AuthAdapter` interface without requiring UI rewrites.

> Status: Reserved placeholder. No Dockerfile or container image exists until backend implementation begins.
