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

const tracerProvider = new NodeTracerProvider({
  spanProcessors: [new LangfuseSpanProcessor({
    baseUrl: process.env.LANGFUSE_BASE_URL || 'https://cloud.langfuse.com',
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

const redis = new Redis(redisUrl, { maxRetriesPerRequest: null });
const worker = new Worker(queueName, analyzeTransaction, { connection: redis });
worker.on('ready', () => console.log('Transaction analysis Worker ready'));
worker.on('failed', (job) => console.error(`Transaction analysis failed; job=${job?.id ?? 'unknown'}`));
worker.on('error', () => console.error('Transaction analysis Worker queue error'));

async function shutdown() {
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
