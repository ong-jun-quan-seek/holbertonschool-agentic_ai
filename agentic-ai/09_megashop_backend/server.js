import express from 'express';

const app = express();
const port = process.env.PORT ?? '3000';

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
  (req, res) => {
    let notification;
    try {
      notification = JSON.parse(req.body);
    } catch {
      return res.status(400).end();
    }
    if (notification === null || typeof notification !== 'object' || Array.isArray(notification)) {
      return res.status(400).end();
    }

    console.log('Received bank payment notification (sender not verified)');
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

app.listen(Number(port), (err) => {
  if (err) {
    console.error(`MegaShop failed to bind port ${port}: ${err.code ?? err.message}`);
    process.exitCode = 1;
    return;
  }

  console.log(`MegaShop listening on port ${port}`);
});
