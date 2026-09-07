'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { EventEmitter } = require('node:events');
const { RecoveryClient } = require('../../main/recovery-client');

test('worker recovery acknowledges durable operations in order and survives client restart', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkflow-worker-test-'));
  const file = path.join(dir, 'recovery.json');
  let client = new RecoveryClient(file);
  t.after(async () => { await client.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  assert.ok(client.worker.threadId > 0);
  const saved = client.save({ key: 'a', content: 'first' });
  const updated = client.save({ key: 'a', content: 'latest' });
  const loaded = client.get();
  assert.deepEqual(await saved, { ok: true });
  assert.deepEqual(await updated, { ok: true });
  assert.equal((await loaded).drafts[0].content, 'latest');
  await client.close();
  client = new RecoveryClient(file);
  assert.equal((await client.get()).drafts[0].content, 'latest');
  const removal = client.remove('a');
  const after = client.get();
  assert.deepEqual(await removal, { ok: true });
  assert.deepEqual(await after, { ok: true, drafts: [] });
});

test('a stopped recovery worker fails outstanding and future requests visibly', async () => {
  const worker = new EventEmitter();
  worker.postMessage = () => {};
  worker.terminate = () => Promise.resolve();
  const client = new RecoveryClient('/unused', { worker });
  const pending = client.save({ key: 'a', content: 'unsaved' });
  worker.emit('error', new Error('worker unavailable'));
  assert.deepEqual(await pending, { ok: false, error: 'worker unavailable' });
  assert.equal((await client.clear()).ok, false);
  await client.close();
});
