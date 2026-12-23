# Strategy Review: MegaShop-B2B

**For:** CTO | **Date:** 2026-12-23 | **Decision needed:** approve a pilot and a validation phase

## 1. Recommendation

**Go, with conditions.** There are two separate decisions:

| Decision | Recommendation | What is still unproven |
| :--- | :--- | :--- |
| **How we build:** agentic development with human review | Start a tracked pilot | Savings are simulated, not measured |
| **What we build:** the MegaShop-B2B architecture | Approve the design for validation, not yet for production | Performance is estimated, and running costs are not yet known |

The ROI supports the first decision only. It covers three development tasks, not the cost of building or running the platform.

## 2. ROI Summary

| | Classic | Agentic | Difference |
| :--- | :--- | :--- | :--- |
| Cost of three tasks | €4,800.00 | €989.50 | **€3,810.50 saved (79%)** |
| Human hours | 88 | 17 | **71 hours freed (81%)** |

### Main savings

- **Developer time is the source of the savings.** Tokens cost only €39.50 in total, so a cheaper model would change little. Review time is the cost to manage.
- **Legacy refactoring saves the most money:** €1,775.00, or 47% of the total. It also needs the most supervision.
- **Authentication has the highest savings rate:** 87%. It is also security-sensitive, so its review should not be shortened to protect that figure.

### How far can we trust it?

The direction is more reliable than the percentage. Human hours would have to be about **five times** higher than simulated before the savings disappeared. For legacy refactoring, the limit is about four times.

The figures exclude tooling, training and rework. **We should not budget on 79%** until a pilot confirms it.

## 3. Architecture Summary

The design isolates each critical requirement, so that one slow or failed component does not stop the others.

| Business need | Technical choice | Result for the business |
| :--- | :--- | :--- |
| Cart under 50 ms, available if the main database fails | Separate cart service on **DynamoDB** | Customers can keep building orders during a main database outage |
| Reliable orders, stock and payments | **PostgreSQL** as the transactional system of record | Related business data stays consistent |
| Complete, immutable legal history | Audit events saved with each change, then archived in **S3 Object Lock** | Archived records cannot be altered during their retention period |
| Banking API averaging 4 seconds | Payments processed through a **queue** | Checkout responds without waiting for the bank |
| 50,000 concurrent users | Auto-scaling services, a CDN, and **Redis** as a cache only | Capacity can grow, and losing the cache loses no business data |

**Limit to know:** if PostgreSQL is down, carts still work for signed-in users, but checkout and new sign-ins may not.

## 4. AI Proposals We Challenged

### Kept: S3 Object Lock in Compliance Mode

**Why:** the legal requirement is immutability, and this enforces it in the storage itself. Even an account's root user cannot change or delete a protected record during its retention period. An audit table in PostgreSQL would be simpler, but a privileged administrator could alter it.

**Condition:** the lock cannot be undone early. Legal must first approve the retention period and the handling of personal data.

### Rejected: Redis as the only cart store

**Why:** Redis was the obvious choice for speed, but it solved one requirement by breaking another. The cart and its audit event were written separately, so a crash between the two could leave a gap in the legal history. The proposed durability setup was also not supported by the managed AWS service.

**Replacement:** DynamoDB saves both in one transaction. It is slower than Redis, but the target is 50 ms, not the lowest possible latency.

### Questioned: the 79% savings as a business case

**Why:** three simulated tasks cannot represent a full platform programme. We use the result to justify a pilot, not to reduce budgets or headcount.

**Lesson:** the first AI design looked convincing but contained a compliance gap. Expert review is part of the method, and its cost belongs in the ROI.

## 5. Main Trade-offs

| Area | What we gain | What we accept |
| :--- | :--- | :--- |
| **Cost** | Managed services reduce operational work | Several paid services, and double write capacity for transactional cart writes. No infrastructure estimate exists yet |
| **Complexity** | Failures stay isolated | More components to run and monitor, including two databases, a cache, a queue and Kafka |
| **Performance** | Fast checkout response despite the slow bank | Estimated cart latency is 25–45 ms, which leaves little margin. Payment results arrive later |
| **Resilience** | Carts survive a PostgreSQL, Redis or Kafka outage | Delayed events, possible duplicates, and a need for reconciliation |
| **Security and compliance** | Tamper-resistant audit archive in a separate account | Mistakes in archived data or retention cannot be corrected early |
| **Vendor dependency** | Less custom code for the cart and audit trail | Stronger reliance on AWS |

**Our priority:** we accept more complexity and cost to protect cart availability and legal evidence. Without those two requirements, a simpler PostgreSQL-based design would be the better choice.

## 6. Conclusion: Would We Recommend This to a Company?

**Yes, conditionally.**

**Agentic development** suits a company with senior engineers able to challenge AI output, solid automated tests, and clear rules on what code and data can be shared with AI tools. We would not recommend it where output would ship without expert review.

**This architecture** suits a company with strict audit duties, high peak traffic, and a team able to operate distributed systems on AWS. It would be excessive for a small platform with modest traffic.

### Conditions before production

| Condition | Evidence required | Suggested owner |
| :--- | :--- | :--- |
| Savings are real | Pilot tracking all hours, rework, defects, tooling and training | Engineering |
| Cart meets its target | P99 under 50 ms at 50,000 concurrent users, including the audit write | Engineering |
| Failures are contained | Cart works with PostgreSQL stopped; no audit event is lost | Engineering |
| Customers are not charged twice | Bank confirms idempotency keys or status lookup; timeout tests pass | Payments |
| Audit design is lawful | Retention period, personal data and scope of "all actions" approved | Legal |
| Running cost is acceptable | Infrastructure estimate at average and peak load | Engineering and Finance |

### When to change course

- **Cart misses 50 ms after tuning:** test durable Valkey, the documented fallback.
- **Bank supports neither idempotency nor status lookup:** budget for manual reconciliation, or reconsider the provider.
- **Pilot savings disappear once review and rework are counted:** limit agentic work to the task types that still pay off.

**Next step:** approve the pilot and the validation tests together, then make the production decision on measured results.

---

**Sources:** [ROI analysis](./ROI_ANALYSIS.md) | [Architecture](./architecture.md) | [ADR-001: storage choices](./ADR-001-databases.md) | [Business context](./business-context.md)
