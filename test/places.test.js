import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findElements } from '../web/places.js';

const reply = (status, body) => new Response(JSON.stringify(body), { status });
const never = signal => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));

test('the browser’s own answer is used, the backup never starts, and repeats are cached', async () => {
  let calls = 0, backups = 0;
  globalThis.fetch = async () => (calls++, reply(200, { elements: [{ id: 1 }] }));
  const backup = async () => { backups++; return []; };
  assert.deepEqual(await findElements('a', backup), [{ id: 1 }]);
  assert.deepEqual(await findElements('a', backup), [{ id: 1 }]);
  assert.equal(calls, 1);
  assert.equal(backups, 0);
});

test('when the browser is refused, the server’s answer is used straight away', async () => {
  globalThis.fetch = async () => reply(502, {});
  assert.deepEqual(await findElements('b', async () => [{ id: 2 }]), [{ id: 2 }]);
});

test('an overloaded server’s empty answer counts as a failure, not as no places', async () => {
  globalThis.fetch = async () => reply(200, { elements: [], remark: 'runtime error: out of memory' });
  assert.deepEqual(await findElements('c', async () => [{ id: 3 }]), [{ id: 3 }]);
});

test('a losing backup is cancelled', async () => {
  let cancelled = false, n = 0;
  globalThis.fetch = async () => (n++ < 1 ? reply(502, {}) : (await new Promise(r => setTimeout(r, 50)), reply(200, { elements: [{ id: 4 }] })));
  const got = await findElements('d', signal => { signal.addEventListener('abort', () => { cancelled = true; }); return never(signal); });
  assert.deepEqual(got, [{ id: 4 }]);
  assert.ok(cancelled);
});
