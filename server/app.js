// The API, shared by the local server (index.js) and the Cloudflare Worker (worker/index.js).
import express from 'express';
import * as google from './providers/google.js';
import { runSearch, runTrip, InputError } from './search.js';
import { ServiceError } from './http.js';
import { checkMenu } from './menu.js';
import { interpret } from './match.js';

export const app = express();
app.use(express.json({ limit: '200kb' }));

const wrap = fn => (req, res, next) => fn(req, res).catch(next);

app.get('/api/config', (req, res) => {
  res.json({ googleEnabled: google.enabled() });
});

// Streams progress lines, then the result, as newline-delimited JSON.
app.post('/api/search', async (req, res) => {
  res.setHeader('Content-Type', 'application/x-ndjson');
  res.setHeader('Cache-Control', 'no-store');
  const send = obj => res.write(JSON.stringify(obj) + '\n');
  try {
    const result = await runSearch(req.body, msg => send({ progress: msg }));
    send({ result });
  } catch (e) {
    if (!(e instanceof InputError || e instanceof ServiceError)) console.error(e);
    send({ error: e instanceof InputError || e instanceof ServiceError ? e.message : 'Something went wrong. Please try again.' });
  }
  res.end();
});

app.post('/api/trip', wrap(async (req, res) => {
  res.json(await runTrip(req.body));
}));

app.post('/api/menu', wrap(async (req, res) => {
  const website = String(req.body.website || '').slice(0, 500);
  const want = String(req.body.want || '').slice(0, 60);
  if (!website || !want) throw new InputError('Missing website or dish.');
  res.json(await checkMenu(website, interpret(want).dishWords));
}));

app.use((err, req, res, next) => {
  if (err instanceof InputError) return res.status(400).json({ error: err.message });
  if (err instanceof ServiceError) return res.status(502).json({ error: err.message });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});
