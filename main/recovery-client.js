'use strict';

const path = require('node:path');
const { Worker } = require('node:worker_threads');

// All operations share one ordered worker. Replies acknowledge durable writes,
// so save/close/quit keep the same ordering guarantees as the synchronous store.
class RecoveryClient {
  constructor(file, { worker, timeoutMs = 30000 } = {}) {
    this.worker = worker || new Worker(path.join(__dirname, 'recovery-worker.js'), { workerData: { file } });
    this.timeoutMs = timeoutMs;
    this.pending = new Map();
    this.nextId = 0;
    this.failure = '';
    this.worker.on('message', ({ id, result }) => {
      const request = this.pending.get(id);
      if (!request) return;
      clearTimeout(request.timer);
      this.pending.delete(id);
      request.resolve(result);
    });
    this.worker.on('error', (error) => this._fail(error.message));
    this.worker.on('exit', () => this._fail('恢复记录工作线程已退出'));
  }

  _fail(message) {
    this.failure = message;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.resolve({ ok: false, error: message });
    }
    this.pending.clear();
  }

  _call(method, value) {
    if (this.failure) return Promise.resolve({ ok: false, error: this.failure });
    return new Promise((resolve) => {
      const id = ++this.nextId;
      const timer = setTimeout(() => {
        this._fail('恢复记录操作超时，写入结果尚未确认，请保存文稿后重启应用');
        this.worker.terminate();
      }, this.timeoutMs);
      this.pending.set(id, { resolve, timer });
      try { this.worker.postMessage({ id, method, value }); }
      catch (error) { this._fail(error.message); }
    });
  }

  get() { return this._call('get'); }
  save(draft) { return this._call('save', draft); }
  remove(key) { return this._call('remove', key); }
  clear() { return this._call('clear'); }
  close() {
    this._fail('恢复记录工作线程已关闭');
    return this.worker.terminate();
  }
}

module.exports = { RecoveryClient };
