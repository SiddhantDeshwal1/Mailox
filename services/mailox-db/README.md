# mailox-db

Reserved service directory for Mailox PostgreSQL database assets and schema migrations.

## Planned Architecture

- Uses an official PostgreSQL container image rather than a custom database image unless a specific extension requires one.
- Schema migrations and seed scripts will live here alongside `mailox-backend` integration contracts.
- Never exposed publicly; binds only to an internal private Podman network shared with `mailox-backend`.

> Status: Reserved placeholder. No Dockerfile or container image exists until database implementation begins.
