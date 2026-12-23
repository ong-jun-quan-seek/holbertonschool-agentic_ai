# MegaShop-B2B: Technical Architecture

## 1. Overview

MegaShop-B2B is a wholesale purchasing platform designed for **50,000 concurrent users** at peak. The architecture responds to three constraints:

| Constraint | Design response |
| :--- | :--- |
| Cart under 50 ms, and available when the main database is down | Separate Cart Service using DynamoDB, with no dependency on PostgreSQL |
| Complete, immutable audit history | Audit events saved in the same transaction as the action, then archived in S3 Object Lock |
| Banking API averaging 4 seconds | Payments processed in the background through a queue |

Storage choices are justified in [ADR-001-databases.md](./ADR-001-databases.md).

## 2. Infrastructure Diagram

Solid lines are direct calls or writes. Dotted lines are asynchronous flows.

```mermaid
flowchart TB
    classDef edge fill:#1e3a5f,stroke:#60a5fa,color:#ffffff
    classDef service fill:#1f2937,stroke:#34d399,color:#ffffff
    classDef queue fill:#4c1d95,stroke:#a78bfa,color:#ffffff
    classDef db fill:#7c2d12,stroke:#fb923c,color:#ffffff
    classDef audit fill:#064e3b,stroke:#10b981,color:#ffffff
    classDef external fill:#7f1d1d,stroke:#f87171,color:#ffffff

    subgraph Clients["B2B Clients: 50,000 concurrent users at peak"]
        WebApp["Web Portal and Mobile App"]
        ERP["Customer ERP and Procurement Systems"]
    end

    subgraph Edge["Edge Layer"]
        CDN["CDN<br/>Static Assets"]:::edge
        WAF["WAF and DDoS Protection"]:::edge
        APIGW["API Gateway and Load Balancer<br/>TLS, JWT Validation, Rate Limiting"]:::edge
        WSGW["Real-Time Gateway<br/>WebSockets or SSE"]:::edge
    end

    subgraph Compute["Auto-Scaling Services, Multi-AZ"]
        CatalogSvc["Catalog and Pricing Service"]:::service
        CartSvc["Cart Service<br/>No PostgreSQL dependency"]:::service
        OrderSvc["Order, Account and Admin Service"]:::service
        PaymentSvc["Payment Workers<br/>Circuit Breaker, Concurrency Limit"]:::service
        NotifySvc["Notification Service"]:::service
    end

    subgraph Storage["Operational Storage, Multi-AZ"]
        CartDB[("DynamoDB<br/>Carts and Cart Audit Events")]:::db
        Redis[("Redis<br/>Catalog and Price Cache Only")]:::db
        PGPrimary[("PostgreSQL Primary<br/>Orders, Accounts, Inventory,<br/>Payment State, Outbox")]:::db
        PGReplica[("PostgreSQL Read Replicas")]:::db
    end

    subgraph Messaging["Messaging"]
        CartRelay["Cart Event Relay<br/>DynamoDB Streams"]:::queue
        OutboxRelay["Outbox Relay"]:::queue
        PayQueue["Payment Queue"]:::queue
        PayDLQ["Payment Dead-Letter Queue<br/>Reconciliation"]:::queue
        EventBus["Kafka Event Bus"]:::queue
    end

    subgraph AuditPipeline["Legal Audit Pipeline"]
        AuditWorker["Audit Ingestion<br/>Deduplication and Hash Chain"]:::audit
        S3WORM[("S3 Object Lock<br/>Compliance Mode<br/>Dedicated Archive Account")]:::audit
        AuditIndex[("Audit Search<br/>OpenSearch or Athena")]:::audit
    end

    subgraph External["External"]
        BankAPI["Banking API<br/>Average 4 seconds"]:::external
    end

    WebApp --> CDN
    WebApp --> WAF
    ERP --> WAF
    WAF --> APIGW
    WSGW -.->|"Payment status"| WebApp

    APIGW --> CatalogSvc
    APIGW -->|"Target: under 50 ms"| CartSvc
    APIGW -->|"Checkout returns 202 Accepted"| OrderSvc

    CatalogSvc --> Redis
    CatalogSvc -->|"Cache miss"| PGReplica

    CartSvc -->|"One transaction:<br/>cart change and audit event"| CartDB
    CartSvc -->|"Optional price lookup"| Redis
    CartDB -.-> CartRelay
    CartRelay -.-> EventBus

    OrderSvc -->|"Read cart"| CartDB
    OrderSvc -->|"One transaction:<br/>state change and outbox"| PGPrimary
    PGPrimary ==>|"Replication"| PGReplica
    PGPrimary -.-> OutboxRelay
    OutboxRelay -.->|"Payment commands"| PayQueue
    OutboxRelay -.->|"Domain and audit events"| EventBus

    PayQueue -.-> PaymentSvc
    PaymentSvc -->|"Pay or check status"| BankAPI
    PaymentSvc -->|"One transaction:<br/>payment state and outbox"| PGPrimary
    PayQueue -.->|"Retries exhausted"| PayDLQ

    EventBus -.->|"Price updates"| CatalogSvc
    EventBus -.->|"Payment results"| NotifySvc
    NotifySvc --> WSGW

    EventBus -.->|"Audit events"| AuditWorker
    AuditWorker -->|"Immutable record"| S3WORM
    AuditWorker -->|"Searchable copy"| AuditIndex
```

## 3. Why One Decision Was Rejected and One Was Kept

The first version of this design was challenged. The full reasoning is in [ADR-001, section 3](./ADR-001-databases.md#3-outcome-of-the-design-challenge).

### Rejected: Redis as the only cart store

The Cart Service wrote to Redis and Kafka separately. A crash between the two could change a cart without recording it, breaking the legal requirement for a complete history. The proposed Redis durability setup was also not supported by ElastiCache.

**Replacement:** DynamoDB saves the cart change and its audit event in one transaction, and remains independent of PostgreSQL. Redis stays as a disposable cache. The trade-off is slower access than Redis, which should still fit the 50 ms target.

### Kept: S3 Object Lock in Compliance Mode

It directly meets the immutability requirement: no user, including the account root user, can change or delete a protected record during its retention period. A database table cannot offer that protection from its own administrators.

**Condition:** locked records cannot be erased early, so personal data must be kept out or encrypted with destroyable keys, and legal must confirm the retention period first.

## 4. How the Design Meets the Constraints

### 4.1 Traffic: 50,000 concurrent users

- The CDN serves static content.
- Services are stateless and scale across Availability Zones.
- Redis and read replicas keep catalog traffic away from the PostgreSQL primary.

### 4.2 Fast and available cart

The following is a planning budget, **not a measurement**:

| Step | Estimate |
| :--- | :--- |
| Network and API Gateway | 15–20 ms |
| Cart Service | 5–10 ms |
| DynamoDB, including the audit event | 5–15 ms |
| **Total** | **25–45 ms** |

The upper end leaves little margin, so a load test must confirm P99 latency before production. Users far from the hosting region may need separate consideration.

| Failure | Effect |
| :--- | :--- |
| PostgreSQL down | Carts still work for signed-in users, because the gateway validates their tokens without PostgreSQL. New sign-ins and checkout may be unavailable, but the cart is saved for later. |
| Redis down | Carts still work. Prices may show as pending until checkout. |
| Kafka down | Carts still work. Audit events wait in DynamoDB and are sent later. |

### 4.3 Complete and immutable audit history

1. Each state change and its audit event are saved in **one transaction**, in DynamoDB for carts and PostgreSQL for everything else.
2. Relays send events through Kafka. Events can be delivered twice, so each has a unique ID for deduplication.
3. The audit service adds a hash chain and writes the events to S3 Object Lock.
4. A regular reconciliation compares source events with the archive to find any that are missing.

Each event records who acted, their organization, the time, the action, and the values before and after.

### 4.4 Slow banking API

At an illustrative 500 checkouts per second, 4-second synchronous calls would hold about 2,000 requests open at once. Payments therefore run in the background:

1. Checkout saves the order as `PAYMENT_PENDING` with its payment command in the outbox, then returns `202 Accepted`.
2. The relay sends the command to the payment queue.
3. Workers call the bank at a controlled rate. A circuit breaker pauses calls when the bank is failing.
4. The result is saved, and the customer is notified in real time.

**Avoiding double charges:** a timeout does not mean that the payment failed. Workers mark it `PAYMENT_UNKNOWN`, then check its status or retry with the same bank-supported idempotency key. If the bank supports neither, the payment goes to manual reconciliation.

## 5. Security and Monitoring

- **Security:** encryption in transit and at rest, role-based access per organization, tokenized payment details, and a separate restricted account for the audit archive.
- **Monitoring:** alerts on cart P99 latency above 40 ms, payment queue age, bank error rate, missing audit events, and stream lag well before the 24-hour DynamoDB Streams limit.
