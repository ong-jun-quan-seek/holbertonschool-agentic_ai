# Product specification: Bank payment notification webhook

## Goal

The bank needs to know that MegaShop received its payment notification. MegaShop operators need a console trace to confirm receipt when troubleshooting a delivery. An acknowledgement confirms receipt only; it does not confirm that MegaShop verified, processed, or settled the payment.

## Scope and priority

Must have: one inbound webhook that receives the bank's JSON payment notifications, records a receipt trace in the service console, and returns HTTP `200 OK` immediately. Node.js and Express are supplied project constraints.

Out of scope: updating orders or payment status, storing notifications, reconciling payments, and handling refunds. None of these actions is required to send the acknowledgement.

## Requirements and acceptance criteria

1. **Receive a notification.** When the bank sends a JSON payment notification that meets the agreed bank contract, the webhook accepts the notification and returns HTTP `200 OK`. A different `2xx` status does not meet this requirement.
2. **Make receipt visible.** For each accepted delivery, a console trace identifies it as a received bank payment notification. The acceptance check sends a notification and verifies that a corresponding receipt entry appears in the service console. The trace must not expose credentials, sensitive payment details, or personal data; logging the full payload is not required.
3. **Acknowledge without waiting for payment processing.** After accepting the notification, the webhook returns `200 OK` without waiting for any payment processing or downstream service. The acceptance check verifies that a compliant notification receives `200 OK` with no downstream payment services available. A numerical response-time target will be set once the bank's acknowledgement deadline is known.

## Bank contract details to confirm

- **Request and response:** Confirm the HTTP method, callback path, required JSON fields, and whether the bank expects a response body in addition to `200 OK`.
- **Sender verification and rejected requests:** Confirm how the bank proves a notification came from it and what responses it expects for malformed JSON, invalid notifications, or failed verification. The success criteria apply only to accepted deliveries.
- **Timing and retries:** Confirm the acknowledgement deadline and when the bank retries a delivery. A repeated delivery is not evidence of a second payment.
- **Trace correlation:** Confirm which notification reference, if any, is approved for logging and can be used to match the bank's delivery to the receipt trace.
