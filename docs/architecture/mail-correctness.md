# Mail delivery, sync ownership, and request lifecycles

Implements approved tasks V1_007–V1_009. PostgreSQL identity storage, external MongoDB/GridFS,
Vault/RAM credentials, and NVIDIA integration retain their existing boundaries.

```mermaid
flowchart LR
    API[Send API] --> Command[Immutable SendCommand v1]
    Command --> Job[MongoDB send job]
    Job --> Sender[Independent sender loop]
    Sender --> Gmail[Gmail API]
    Gmail --> Reconcile[Reconciliation only after uncertain dispatch]
    Push[Pub/Sub webhook] --> Generation[Durable requested generation]
    Generation --> Lease[Mailbox lease and heartbeat]
    Lease --> Sync[Backfill and history catch-up]
    View[Inbox view] --> Hook[useInboxThreads]
    Hook --> Guard[Abort signal and request generation]
    Guard --> Store[Current-view state]
```

## Sending contract

- `POST /api/v1/mail/send` retains its request shape and `Idempotency-Key` requirement. The
  request's content is authoritative. Optional draft and attachment references must belong to
  the authenticated user and agree with the selected mailbox/draft.
- A versioned, frozen `SendCommand` contains recipients, sender, bodies, headers, Message-ID,
  and job-owned attachment copies. Later draft edits or deletion do not change delivery.
- The job's request hash is checked both before insertion and after a concurrent unique-key
  collision. Reusing a key with different content returns `409 IDEMPOTENCY_CONFLICT`.
- Each worker claim has a unique owner. Dispatch persists `dispatch_started` before calling
  Gmail. Expired claims cannot commit results or begin a second dispatch. A crash in the
  gap before the provider call is conservatively treated as uncertain delivery.
- Once dispatch may have occurred, retries only search Gmail Sent using the saved Message-ID.
  Five processing attempts bound automatic reconciliation. An unresolved job enters
  `delivery_unknown`; it is not automatically resent. The user must check Gmail Sent before
  composing and explicitly confirming another send. This does not promise exactly-once delivery.
- `reconciling` and `delivery_unknown` are additive response statuses. The Scheduled view
  includes both and explains them. `GET /send-jobs?status=` also accepts comma-separated statuses.
- Snapshot blobs for `sent`, `failed`, and `cancelled` jobs expire seven days after the terminal
  transition. Pending and uncertain jobs retain their copies. Cleanup is explicit, not a TTL
  deletion of GridFS metadata. Unreferenced snapshot blobs older than one day are reclaimed
  after checking job references; disconnecting a mailbox purges its job-owned copies.

## Sync ordering and recovery

- `mailbox_sync_state` stores a renewable owner, expiry, and increasing generation. Jobs for
  one mailbox share this lease; unrelated mailboxes can be processed independently.
- A heartbeat renews mailbox and job leases every third of the configured lease duration.
  Provider responses are checked against ownership before applying them. Checkpoints and job
  completions require a current owner; message/thread writes carry generation guards.
- Deleted message IDs remain tombstones, excluded from reader queries, so replay cannot
  resurrect them. Message writes and thread summaries remain idempotent across restarts.
- Enqueue increments `requested_generation` even during a running job. Completion consumes
  only its captured generation; newer work leaves the job pending. Webhook deduplication is
  recorded after durable queue writes, allowing a failed enqueue to be retried safely.
- Backfill captures a starting history checkpoint, imports the selected window, then catches
  up from that checkpoint. Individual message history IDs never advance the mailbox cursor.
  An interrupted backfill stays incomplete and is rebuilt before normal incremental sync.
- Sending and sync run in separate loops with separate HTTP clients. A large backfill cannot
  occupy the sender loop. The store remains compatible with standalone MongoDB; no replica
  set or cross-document transaction is required.

## Inbox request lifecycle

`useInboxThreads` owns cached/remote search, list loading, scheduled jobs, and pagination.
Account, folder, category, label, query, search mode, unread filter, and authenticated identity
define the current view. View changes cancel old requests and reset selection/cursors.
Response generation checks reject stale results, errors, and loading updates even if the
transport ignores cancellation. SSE refreshes enter the same lifecycle. Logout invalidates
requests synchronously, clears private state, and prevents late responses from restoring it.

## Rollout and verification

1. Stop all old mail workers before accepting new-format jobs. Replace API and worker images
   together; do not mix worker versions. Pause auto-deployment for this coordinated rollout
   using the existing deployment runbook. No production rollout is performed by these changes.
2. Run the existing MongoDB index bootstrap. New retention indexes are additive and do not
   expire documents automatically. No PostgreSQL migration or new credential is required.
3. Start the new API and worker. Complete, self-contained legacy send payloads without draft
   or attachment dependencies can be converted under their claim; incomplete legacy jobs are
   held as `delivery_unknown` without guessing their content. Legacy sync jobs receive an
   initial request generation when claimed.
4. Keep old workers stopped on rollback. Do not let an old worker consume new or uncertain
   jobs; stop mail processing and roll forward with a correction instead.
5. Monitor queue lag, mailbox reauthentication, expired/stale leases, scheduled-send lateness,
   `send_jobs_reconciling`, and `send_jobs_delivery_unknown`. Logs contain job/account IDs and
   status metadata, not message content or credentials.

Backend verification requires the declared development dependencies. CI runs a temporary
MongoDB 8 service and fails if required dependencies or its test database configuration are
absent. Locally, use a disposable database instance with:

```bash
cd services/mailox-backend
pytest --mongodb-url mongodb://127.0.0.1:27028
```

Tests create uniquely named test databases and drop only those databases. Never point this
option at production. Coverage includes API-to-worker MIME fidelity, attachment retention,
idempotency collisions, cancel/claim races, expired ownership, notification/completion races,
backfill catch-up, failed webhook retries, and frontend response reordering/logout.

The InterviewReady lessons applied are Command and immutable state (lessons 12 and 13),
keyed event ordering and retries (lesson 15), and Single Responsibility/dependency inversion
(lessons 03 and 08). The existing broad repository is intentionally retained; this work
extracts only responsibilities needed for the approved correctness fixes.

## Verified implementation

On 2026-12-11: 62 backend tests passed with real MongoDB and no skips; 17 database tests
plus 9 subtests passed; 60 frontend unit tests passed; 33 Playwright desktop/mobile tests
passed with one existing desktop-only case skipped on mobile. Ruff, ESLint, TypeScript,
changed-file Prettier checks, secret-name validation, CI YAML parsing, and the Next.js
production build passed. Gmail/NVIDIA calls use controlled test doubles; no production
mailboxes were connected or messages sent during verification.
