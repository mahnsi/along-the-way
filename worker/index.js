// Runs the app on Cloudflare. Files in web/ are served by Cloudflare itself; only /api/ reaches this code.
import { httpServerHandler } from 'cloudflare:node';
import { app } from '../server/app.js';

app.listen(3000);
const api = httpServerHandler({ port: 3000 });

export default {
  async fetch(request, env, ctx) {
    if (new URL(request.url).pathname === '/api/search') {
      const visitor = request.headers.get('CF-Connecting-IP') || 'unknown';
      const { success } = await env.SEARCH_LIMIT.limit({ key: visitor });
      if (!success) {
        // Like other search errors: a line of JSON with status 200, so the page shows the message.
        return new Response(JSON.stringify({ error: 'Too many searches in a row. Try again in a minute.' }) + '\n', {
          headers: { 'Content-Type': 'application/x-ndjson' },
        });
      }
    }
    return api.fetch(request, env, ctx);
  },
};
