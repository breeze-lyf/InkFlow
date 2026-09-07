'use strict';

const { parentPort, workerData } = require('node:worker_threads');
const { RecoveryStore } = require('./recovery-store');

const store = new RecoveryStore(workerData.file);
parentPort.on('message', ({ id, method, value }) => {
  try {
    if (!['get', 'save', 'remove', 'clear'].includes(method)) throw new Error('未知恢复操作');
    parentPort.postMessage({ id, result: store[method](value) });
  } catch (error) {
    parentPort.postMessage({ id, result: { ok: false, error: error.message } });
  }
});
