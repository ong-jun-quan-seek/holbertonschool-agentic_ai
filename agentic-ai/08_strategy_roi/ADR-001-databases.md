# ADR-001: Storage Architecture for MegaShop-B2B

- **Status:** Accepted, revised after design challenge
- **Date:** 2026-12-23
- **Related document:** [architecture.md](./architecture.md)

## 1. Context

MegaShop-B2B is a wholesale purchasing platform expecting **50,000 concurrent users** at peak. Three constraints drive the storage choices:

1. **Cart:** latency under 50 ms, and available while the main database is down.
2. **Audit:** a complete, immutable history of all actions, kept for legal purposes.
3. **Payments:** the external banking API takes 4 seconds on average.

These workloads need different guarantees. In particular, the cart cannot depend on the main database, and an ordinary database table is not immutable, because an administrator can change it.

## 2. Decision

| Workload | Storage | Role |
| :--- | :--- | :--- |
| Shopping cart | **DynamoDB** with DynamoDB Streams | Source of truth for carts, independent of PostgreSQL |
| Catalog and price cache | **Redis** | Disposable cache; losing it loses no business data |
| Orders, accounts, inventory, payment state | **PostgreSQL** (Multi-AZ, read replicas) | Transactional system of record, including the outbox |
| Legal audit archive | **S3 Object Lock, Compliance Mode** | Immutable system of record for audit events |

Kafka transports audit events to the archive. OpenSearch or Athena provides search. Neither is the legal record.

## 3. Outcome of the Design Challenge

The first version of this ADR was challenged: one decision was rejected and one was kept.

| Verdict | Decision | Main reason |
| :--- | :--- | :--- |
| **Rejected** | Redis as the only cart store | A cart change and its audit event were two separate writes, so audit events could be lost |
| **Kept** | S3 Object Lock in Compliance Mode | It directly enforces the immutability the business requires |

### 3.1 Why Redis was rejected as the cart store

**The deciding reason is audit completeness.** The original Cart Service wrote the cart to Redis, then published an event to Kafka. A crash between those steps would change the cart without leaving an audit record, which breaks constraint 2.

**The original durability design was also invalid.** It combined append-only files (AOF) with Multi-AZ failover, but ElastiCache does not allow AOF on Multi-AZ replication groups [1]. Standard replication is asynchronous, so a failover can lose recent writes [2].

**Why DynamoDB replaces it:**

- **Atomic audit capture:** one transaction writes the cart change and its audit event. Either both are saved or neither is. DynamoDB Streams then delivers the event to the audit pipeline.
- **Durability:** data is replicated synchronously across three Availability Zones [3].
- **Independence:** a PostgreSQL outage does not affect it.
- **Speed:** AWS describes its performance as single-digit milliseconds [3], which should fit the 50 ms budget. This must be confirmed by a load test.

**What we considered against this choice:** ElastiCache for Valkey 9.0+ now offers synchronous Multi-AZ durability [4], so data loss alone no longer rules out a Redis-compatible store. It remains a credible fallback. We prefer DynamoDB because its transactions and change stream provide the audit path with less custom work.

**What we give up:** Redis reads are faster, and transactional DynamoDB writes consume twice the write capacity of standard writes. We accept this because the target is 50 ms, not 1 ms, and a complete audit history is mandatory.

**Correction to the first version:** DynamoDB was originally dismissed partly over its 400 KB item limit. Storing each cart line as its own item avoids that limit.

### 3.2 Why S3 Object Lock was kept

- **It enforces immutability in storage.** In Compliance Mode, no user, including the account root user, can overwrite or delete a protected object version or shorten its retention [5].
- **It has regulatory precedent.** It has been assessed for use in environments subject to SEC 17a-4, CFTC and FINRA rules [5]. This does not make MegaShop compliant by itself.
- **It is separate from operations.** A fault or compromise in PostgreSQL, DynamoDB or Kafka cannot alter archived records.
- **It suits long retention.** Object storage avoids growing the operational database with years of audit data.

**Alternatives challenged:** Governance Mode was rejected because users with special permissions can bypass it. An append-only PostgreSQL table was rejected because a privileged user can alter it.

**Conditions for keeping it:**

| Limitation | Required control |
| :--- | :--- |
| Locked records cannot be erased, which can conflict with privacy erasure requests | Keep direct personal data out of events, or encrypt it with keys that can be destroyed; legal must approve the approach |
| Deleting the AWS account removes the protection [5] | Use a dedicated, tightly restricted log-archive account |
| A wrong retention period cannot be shortened | Legal confirms the period before Compliance Mode is enabled; test in Governance Mode first |
| It protects only what reaches it | Capture events atomically at the source (section 3.1) and reconcile source events against the archive |

## 4. Other Storage Choices

### PostgreSQL for orders and payments

Orders, contract prices, credit limits and inventory are closely related and need transactions. PostgreSQL also supports the slow bank integration: the order, payment command and audit event are committed together using an **outbox**, then a relay publishes them.

This does **not** guarantee exactly-once payment. If a bank call times out, the bank may still have taken the payment. Workers must use a bank-supported idempotency key or check the payment status before retrying. If the bank offers neither, uncertain payments need manual reconciliation.

### Redis as a cache

Redis still serves catalog and contract-price data quickly. If it is unavailable, the cart accepts the product and quantity and marks the price as pending. Checkout always confirms price and stock in PostgreSQL.

## 5. Alternatives Rejected

| Alternative | Reason |
| :--- | :--- |
| PostgreSQL for everything | A main database outage would take down the cart |
| Redis or durable Valkey for carts | See section 3.1; durable Valkey remains the fallback |
| Document database for orders | Orders, credit and inventory are strongly relational |
| Audit table in PostgreSQL | Privileged users could alter it |
| Kafka as the permanent audit record | It is suited to transport, and does not provide the same storage-level lock |

## 6. Consequences

**Benefits**

- Carts remain available when PostgreSQL or Redis is down.
- Cart changes and audit events cannot diverge at the point of capture.
- Archived audit records cannot be altered during their retention period.

**Costs and risks**

| Risk | Mitigation |
| :--- | :--- |
| Another database to operate, and stronger AWS dependency | Use the managed service; keep cart storage behind a clear service boundary |
| DynamoDB Streams keeps records for only 24 hours [6] | Alert on lag early; keep the audit event items in DynamoDB for 7 days so they can be replayed |
| Events may be processed more than once | Give each event a unique ID and remove duplicates |
| A transaction is limited to 100 items [7] | Split bulk cart imports into batches, each with its own audit event |
| Cached prices may be out of date | Reconfirm price and stock at checkout |

## 7. Validation Required

The performance figures in this design are estimates or vendor statements, **not measurements of this system**. Before production:

1. Load-test the cart at 50,000 concurrent users, with P99 latency under 50 ms including the audit write.
2. Stop PostgreSQL, then Redis, and confirm that the cart still works.
3. Interrupt the audit pipeline and confirm that every event reaches the archive.
4. Simulate bank timeouts and confirm that no customer is charged twice.

**Reconsider DynamoDB** if test 1 fails after tuning. The first alternative to test is durable Valkey.

**Open questions**

- **Legal:** how long must records be kept, and does "all actions" include views and searches? This design assumes state-changing actions only.
- **Bank:** does the API support idempotency keys or payment status lookup?

## 8. References

1. [ElastiCache engine parameters](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/ParameterGroups.Engine.html)
2. [ElastiCache Multi-AZ and its limitations](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/AutoFailover.html)
3. [DynamoDB FAQs](https://aws.amazon.com/dynamodb/faqs/)
4. [Durability in ElastiCache](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/durability.html)
5. [S3 Object Lock](https://docs.aws.amazon.com/AmazonS3/latest/userguide/object-lock.html)
6. [DynamoDB Streams](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html)
7. [DynamoDB constraints](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html)
