import { Queue } from 'bullmq';
import express from 'express';
import Redis from 'ioredis';
import { queueName, redisUrl } from './queue.js';

const app = express();
const port = process.env.PORT ?? '3000';
const redis = new Redis(redisUrl, {
  enableOfflineQueue: false,
  maxRetriesPerRequest: 0,
  commandTimeout: 2000,
});
const queue = new Queue(queueName, {
  connection: redis,
  defaultJobOptions: {
    removeOnComplete: true,
    removeOnFail: 100,
  },
});
queue.on('error', () => console.error('Bank validation queue connection error'));

app.disable('x-powered-by');

app.post(
  '/webhooks/bank',
  (req, res, next) => {
    const mediaType = req.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    if (mediaType !== 'application/json') {
      return res.status(415).end();
    }
    next();
  },
  express.text({ type: 'application/json', limit: '100kb', inflate: false }),
  async (req, res) => {
    let notification;
    try {
      notification = JSON.parse(req.body);
    } catch {
      return res.status(400).end();
    }
    if (notification === null || typeof notification !== 'object' || Array.isArray(notification)) {
      return res.status(400).end();
    }

    const { amount, currency } = notification;
    let job;
    try {
      if (redis.status !== 'ready') return res.status(503).end();
      job = await queue.add('analyze-transaction', {
        amount: Number.isFinite(amount) ? amount : null,
        currency: typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) ? currency : null,
      });
    } catch {
      console.error('Could not queue bank payment notification');
      return res.status(503).end();
    }

    console.log(`Received bank payment notification (sender not verified); job=${job.id}`);
    res.status(200).end();
  },
);

app.use((err, _req, res, next) => {
  if (res.headersSent) return next(err);

  if ([400, 413, 415].includes(err.status)) {
    return res.status(err.status).end();
  }

  console.error('Bank webhook request failed');
  res.status(500).end();
});

const server = app.listen(Number(port), (err) => {
  if (err) {
    console.error(`MegaShop failed to bind port ${port}: ${err.code ?? err.message}`);
    process.exitCode = 1;
    redis.disconnect();
    return;
  }

  console.log(`MegaShop listening on port ${port}`);
});

function shutdown() {
  server.close(async () => {
    try {
      await queue.close();
    } catch {
      process.exitCode = 1;
    } finally {
      redis.disconnect();
    }
  });
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
