# Product specification: Bank webhook, order validation, and status updates

## Goal

The bank needs a prompt acknowledgement of its payment notification, even when order validation is slow. MegaShop needs accepted notifications to reach a separate Worker for validation, and operators need a receipt trace to troubleshoot deliveries. An acknowledgement confirms that MegaShop accepted the notification for processing; it does not confirm successful order validation, payment verification, or settlement.

## Scope and priority

Must have: one inbound webhook that accepts the bank's JSON payment notifications, queues order-validation work, records a receipt trace, and returns HTTP `200 OK` without waiting for validation. A separate Worker consumes queued work and performs order validation. Node.js and Express remain supplied project constraints.

Deployment constraint: `docker-compose.yml` must define the webhook service, a separate Worker service, and a Redis container. Redis serves as the message broker for the validation queue and the available cache; no separate caching behavior is required for this backlog item.

Out of scope for the bank webhook backlog item: updating order or payment status, long-term notification archival, reconciling payments, and handling refunds. Queueing a notification for validation is in scope. Worker-driven order status updates are covered in the separate backlog item below.

## Requirements and acceptance criteria

1. **Queue before acknowledging.** When the bank sends a JSON payment notification that meets the agreed bank contract, the webhook returns HTTP `200 OK` after Redis accepts the validation job. A different `2xx` status does not meet this requirement. If the job cannot be queued, the webhook must not return a success response; the exact error response is subject to the bank contract.
2. **Make receipt visible.** For each accepted delivery, a console trace identifies it as a received bank payment notification. The acceptance check sends a notification and verifies that a corresponding receipt entry appears in the service console. The trace must not expose credentials, sensitive payment details, or personal data; logging the full payload is not required.
3. **Acknowledge independently of the Worker.** With Redis available and the Worker stopped, a compliant notification still receives `200 OK`. When the Worker starts, it consumes the queued job and performs order validation without the bank resending the notification. A numerical response-time target will be set once the bank's acknowledgement deadline is known.
4. **Verify the queue failure path.** With Redis unavailable, a compliant notification does not receive a `2xx` response. This prevents MegaShop from confirming acceptance when the work could not be queued.
5. **Verify the deployment topology.** Starting the Compose stack brings up the webhook, Worker, and Redis as separate services. Sending a compliant notification demonstrates that the webhook queues the job in Redis and the Worker consumes it.

## Bank contract details to confirm

- **Request and response:** Confirm the HTTP method, callback path, required JSON fields, and whether the bank expects a response body in addition to `200 OK`.
- **Sender verification and rejected requests:** Confirm how the bank proves a notification came from it and what responses it expects for malformed JSON, invalid notifications, or failed verification. The success criteria apply only to accepted deliveries.
- **Timing and retries:** Confirm the acknowledgement deadline and when the bank retries a delivery. A repeated delivery is not evidence of a second payment.
- **Trace correlation:** Confirm which notification reference, if any, is approved for logging and can be used to match the bank's delivery to the receipt trace.

## Order validation details to confirm

- **Validation rules:** Confirm which order checks are required and what should happen when a notification fails validation.
- **Recovery and duplicates:** Confirm how transient Worker errors and repeated notifications should be handled, and whether queued jobs must survive a Redis restart.

## Backlog item: Worker-driven order status updates

**Goal and priority:** Operations staff need order statuses they can trust. The Worker must save valid order status updates in the database, and it must obtain human approval before setting an order to `Refunded`.

**Acceptance criteria**

1. **Other statuses:** Given an otherwise valid update to a status other than `Refunded`, the Worker saves the new status without requiring approval under this rule.
2. **Awaiting approval:** When a request to set an order to `Refunded` has no human decision, the Worker does not change the order's status as a result of that request. A retry or delay does not count as approval.
3. **Approved:** When a human approves a specific refund status update, the Worker saves `Refunded` for the order identified by that request. Approval for a different order or request does not qualify.
4. **Rejected:** When a human rejects the update, the Worker does not set the order to `Refunded` for that request, including if the request is retried.

**Success measure:** Zero Worker-applied `Refunded` updates without prior human approval for the specific change.

**Out of scope:** Issuing a refund, moving money, or changing payment status. This backlog item governs the order status only.

**Decisions to confirm**

- Who may approve or reject a refund status update, and where should they record the decision?
- After a rejection, may someone submit a new request for the same order?
