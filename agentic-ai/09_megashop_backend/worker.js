import { createInterface } from 'node:readline/promises';
import { LangfuseSpanProcessor } from '@langfuse/otel';
import { startObservation } from '@langfuse/tracing';
import { NodeTracerProvider } from '@opentelemetry/sdk-trace-node';
import { Worker } from 'bullmq';
import Redis from 'ioredis';
import { queueName, redisUrl } from './queue.js';

const required = [
  'GOOGLE_GENERATIVE_AI_API_KEY',
  'GEMINI_MODEL',
  'LANGFUSE_PUBLIC_KEY',
  'LANGFUSE_SECRET_KEY',
];
const missing = required.filter((name) => !process.env[name]?.trim());
if (missing.length) {
  console.error(`Missing Worker configuration: ${missing.join(', ')}`);
  process.exit(1);
}

const model = process.env.GEMINI_MODEL.trim().replace(/^models\//, '');
const geminiBaseUrl = (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
const geminiUrl = new URL(`${geminiBaseUrl}/v1beta/models/${encodeURIComponent(model)}:generateContent`);
const outcomes = ['looks_consistent', 'needs_review', 'insufficient_data'];
const langfuseBaseUrl = (process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com').replace(/\/+$/, '');
const shutdownSignal = new AbortController();

const tracerProvider = new NodeTracerProvider({
  spanProcessors: [new LangfuseSpanProcessor({
    baseUrl: langfuseBaseUrl,
  })],
});
tracerProvider.register();

async function analyzeTransaction(job) {
  const { amount, currency } = job.data;
  const generation = startObservation('gemini.transaction-analysis', { model }, { asType: 'generation' });

  try {
    const response = await fetch(geminiUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-goog-api-key': process.env.GOOGLE_GENERATIVE_AI_API_KEY,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
      body: JSON.stringify({
        contents: [{ parts: [{ text: [
          'Review this synthetic payment notification for data quality only.',
          'Use insufficient_data if amount or currency is missing (null).',
          'Otherwise use needs_review if the amount is not positive or the currency is not a recognized ISO 4217 code.',
          'Otherwise use looks_consistent. Do not infer order validity, payment authenticity, or settlement.',
          JSON.stringify({ amount, currency }),
        ].join('\n') }] }],
        generationConfig: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: 'OBJECT',
            properties: { outcome: { type: 'STRING', enum: outcomes } },
            required: ['outcome'],
          },
        },
      }),
    });
    generation.update({ metadata: { httpStatus: response.status } });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('Gemini request rejected');
    }

    const result = await response.json();
    const candidate = result.candidates?.[0];
    if (candidate?.finishReason !== 'STOP') throw new Error('Gemini did not complete');
    const text = candidate.content?.parts?.filter((part) => !part.thought)
      .map((part) => part.text).join('');
    const outcome = JSON.parse(text)?.outcome;
    if (!outcomes.includes(outcome)) throw new Error('Invalid Gemini outcome');

    const usage = result.usageMetadata;
    if (Number.isInteger(usage?.promptTokenCount) && Number.isInteger(usage?.totalTokenCount)) {
      generation.update({ usageDetails: { input: usage.promptTokenCount, total: usage.totalTokenCount } });
    }
    generation.update({ metadata: { outcome } });
    console.log(`Transaction analysis completed; job=${job.id} outcome=${outcome} trace=${generation.traceId}`);
    return outcome;
  } catch {
    generation.update({ level: 'ERROR', statusMessage: 'Gemini transaction analysis failed' });
    throw new Error('Gemini transaction analysis failed');
  } finally {
    generation.end();
  }
}

async function askForRefundDecision({ orderId, requestId }) {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error('Refund approval requires an interactive Worker terminal');
  }

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const closed = new AbortController();
  terminal.once('close', () => closed.abort());
  terminal.once('SIGINT', () => process.kill(process.pid, 'SIGINT'));
  const signal = AbortSignal.any([closed.signal, shutdownSignal.signal]);
  try {
    for (;;) {
      const answer = await terminal.question(
        `Set order ${orderId} to Refunded (request ${requestId})? [y/n] `,
        { signal },
      );
      const decision = answer.trim().toLowerCase();
      if (decision === 'y' || decision === 'n') return decision;
    }
  } finally {
    terminal.close();
  }
}

async function scoreRefundDecision(traceId, decision) {
  const credentials = Buffer.from(
    `${process.env.LANGFUSE_PUBLIC_KEY}:${process.env.LANGFUSE_SECRET_KEY}`,
  ).toString('base64');
  const response = await fetch(`${langfuseBaseUrl}/api/public/scores`, {
    method: 'POST',
    headers: { authorization: `Basic ${credentials}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      traceId,
      name: 'refund_approval',
      dataType: 'BOOLEAN',
      value: decision === 'y' ? 1 : 0,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error('Langfuse rejected the refund approval score');
}

const applyStatusOnce = `
  if redis.call('HGET', KEYS[1], 'applied') then return 0 end
  redis.call('HSET', KEYS[2], ARGV[1], ARGV[2])
  redis.call('HSET', KEYS[1], 'applied', '1')
  return 1
`;

async function updateOrderStatus(job) {
  const run = startObservation('worker.order-status-update');
  try {
    const { requestId, orderId, status } = job.data ?? {};
    const isId = (value) => typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value);
    if (!isId(requestId) || !isId(orderId) || typeof status !== 'string'
      || !/^[a-z][a-z0-9 _-]{0,63}$/i.test(status.trim())) {
      throw new Error('Invalid order status update job');
    }
    const isRefund = status.trim().toLowerCase() === 'refunded';
    const target = isRefund ? 'Refunded' : status.trim();
    const requestKey = `megashop:order-status:request:${requestId}`;
    const update = JSON.stringify([orderId, target]);

    await redis.hsetnx(requestKey, 'update', update);
    if (await redis.hget(requestKey, 'update') !== update) {
      throw new Error('Order status request ID is already bound to another update');
    }

    if (isRefund) {
      let decision = await redis.hget(requestKey, 'decision');
      if (decision === null) {
        const answer = await askForRefundDecision({ orderId, requestId });
        await redis.hsetnx(requestKey, 'decision', answer);
        decision = await redis.hget(requestKey, 'decision');
      }
      if (decision !== 'y' && decision !== 'n') throw new Error('Invalid stored refund decision');
      await scoreRefundDecision(run.traceId, decision);
      if (decision === 'n') {
        run.update({ output: { outcome: 'rejected' } });
        return 'rejected';
      }
    }

    await redis.eval(applyStatusOnce, 2, requestKey, 'megashop:order-status', orderId, target);
    run.update({ output: { outcome: 'applied' } });
    return 'applied';
  } catch (error) {
    run.update({ level: 'ERROR', statusMessage: 'Order status update failed' });
    throw error;
  } finally {
    run.end();
  }
}

const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
const worker = new Worker(queueName, (job) => {
  if (job.name === 'update-order-status') return updateOrderStatus(job);
  if (job.name === 'analyze-transaction') return analyzeTransaction(job);
  throw new Error('Unsupported Worker job');
}, { connection: redis, concurrency: 1 });
worker.on('ready', () => console.log('Transaction analysis Worker ready'));
worker.on('failed', (job, error) => {
  const reason = error.name === 'AbortError' ? 'Approval interrupted' : error.message;
  console.error(`Worker job failed; job=${job?.id ?? 'unknown'} reason=${reason}`);
});
worker.on('error', () => console.error('Transaction analysis Worker queue error'));

async function shutdown() {
  shutdownSignal.abort();
  try {
    await worker.close();
  } catch {
    process.exitCode = 1;
    console.error('Could not close the Worker cleanly');
  } finally {
    redis.disconnect();
    try {
      await tracerProvider.shutdown();
    } catch {
      process.exitCode = 1;
      console.error('Could not shut down tracing cleanly');
    }
  }
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
