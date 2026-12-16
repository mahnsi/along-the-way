// Runs the app on this computer. The deployed version starts from worker/index.js.
import express from 'express';
import path from 'node:path';
import { app } from './app.js';
import * as google from './providers/google.js';

app.use(express.static(path.join(import.meta.dirname, '..', 'web')));

const port = +process.env.PORT || 3000;
app.listen(port, () => {
  console.log(`Along the Way running at http://localhost:${port}`);
  console.log(`Place data: OpenStreetMap${google.enabled() ? ' + Google Places' : ''}`);
});
