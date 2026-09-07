'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const App = require('../../renderer/js/app');
const SaveAsAssets = require('../../renderer/js/save-as-assets');

function setup(t, { duringPrepare, duringWrite, failedPrepare = false } = {}) {
  const original = { ...App };
  const tab = { key: '/old/a.md', path: '/old/a.md', name: 'a.md', cachedValue: '![a](assets/a.png)', savedValue: '', dirty: true };
  const writes = [];
  global.P = { normalize: (s) => s, basename: (s) => s.split('/').pop() };
  global.SaveAsAssets = SaveAsAssets;
  global.toast = () => {};
  global.FileTree = { refresh() {} };
  global.Editor = {
    rekey() {},
    setValueForKey: (key, value) => { assert.equal(key, tab.key); tab.cachedValue = value; },
  };
  global.ink = {
    saveAsDialog: async () => '/new/b.md',
    prepareSaveAs: async () => {
      if (duringPrepare) tab.cachedValue += '\nnew input';
      return failedPrepare ? { ok: false, error: 'missing image' } : {
        ok: true, content: '![a](assets/copied.png)',
        replacements: [{ value: 'assets/a.png', replacement: 'assets/copied.png' }],
      };
    },
    writeFile: async (p, content) => {
      writes.push({ p, content });
      if (duringWrite) tab.cachedValue += '\nnew input';
      return { ok: true };
    },
    addRecent() {},
  };
  App.tabs = [tab]; App.active = 0;
  App._tabValue = () => tab.cachedValue;
  App._finishSuccessfulWrite = async (target, value) => {
    target.dirty = target.cachedValue !== value;
    return true;
  };
  App._syncFileWatchers = async () => {};
  App._persistSession = () => {};
  t.after(() => {
    Object.assign(App, original);
    for (const name of ['P', 'SaveAsAssets', 'toast', 'FileTree', 'Editor', 'ink']) delete global[name];
  });
  return { tab, writes };
}

test('save-as updates document paths only after prepared image content has been written', async (t) => {
  const { tab, writes } = setup(t);
  assert.equal(await App.saveAs(), true);
  assert.deepEqual(writes, [{ p: '/new/b.md', content: '![a](assets/copied.png)' }]);
  assert.equal(tab.cachedValue, writes[0].content);
  assert.equal(tab.path, '/new/b.md');
});

test('missing assets abort save-as without writing or changing the active document', async (t) => {
  const { tab, writes } = setup(t, { failedPrepare: true });
  assert.equal(await App.saveAs(), false);
  assert.equal(writes.length, 0);
  assert.equal(tab.path, '/old/a.md');
});

test('typing during asset preparation aborts the stale save and retains all input', async (t) => {
  const { tab, writes } = setup(t, { duringPrepare: true });
  assert.equal(await App.saveAs(), false);
  assert.equal(writes.length, 0);
  assert.match(tab.cachedValue, /new input/);
  assert.equal(tab.path, '/old/a.md');
});

test('typing during document write leaves newer edits in the original document and a valid saved copy', async (t) => {
  const { tab, writes } = setup(t, { duringWrite: true });
  assert.equal(await App.saveAs(), false);
  assert.equal(writes[0].content, '![a](assets/copied.png)');
  assert.match(tab.cachedValue, /new input/);
  assert.equal(tab.path, '/old/a.md');
  assert.equal(tab.dirty, true);
});
