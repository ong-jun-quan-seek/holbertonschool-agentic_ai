# MegaShop Worker: order status updates

Start the stack with `docker compose up -d --build`, then run
`docker compose attach --sig-proxy=false worker` in an interactive terminal.
Use Ctrl+P, Ctrl+Q to detach without stopping the Worker. `docker compose logs`
shows output but cannot send replies.

An application producer submits `update-order-status` jobs to the existing
`bank-order-validation` queue separately from the bank webhook. Supply
`requestId`, `orderId`, and `status`. Use a unique `requestId` per logical update
and reuse it on retries. Both IDs may use letters, digits, underscores, and
hyphens. To try it from another terminal:

```sh
docker compose exec -T worker node --input-type=module -e '
  import { Queue } from "bullmq";
  import Redis from "ioredis";
  import { queueName, redisUrl } from "./queue.js";
  const [requestId, orderId, status] = process.argv.slice(1);
  const redis = new Redis(redisUrl);
  const queue = new Queue(queueName, { connection: redis });
  try {
    await queue.add("update-order-status", { requestId, orderId, status },
      { jobId: `order-status-${requestId}`, removeOnComplete: true });
  } finally {
    await queue.close();
    redis.disconnect();
  }
' refund-example-1 order-example-1 Refunded
```

In the attached terminal, enter `y` to approve or `n` to cancel. Other input
repeats the question. Redis records the decision per request, so retrying the
same request cannot override it. If the job fails, retry the existing BullMQ
job rather than assigning the same update a new request ID. Non-refund updates
do not need confirmation, but while a refund is waiting, this Worker does not
start another job.
Inspect the saved status with
`docker compose exec -T redis redis-cli HGET megashop:order-status order-example-1`.
In Langfuse, the `worker.order-status-update` trace carries a boolean
`refund_approval` score: `1` for approval, `0` for rejection. The score records
the decision, not whether a later database write succeeded.
