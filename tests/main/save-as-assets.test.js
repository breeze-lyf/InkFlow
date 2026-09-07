'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { PathGrants } = require('../../main/path-grants');
const { authorizeDocumentAssets } = require('../../main/document-assets');
const { prepareSaveAsAssets } = require('../../main/save-as-assets');
const { references, rewrite } = require('../../renderer/js/save-as-assets');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inkflow-save-as-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const from = path.join(dir, 'old', 'note.md');
  const to = path.join(dir, 'new', 'copy.md');
  fs.mkdirSync(path.join(dir, 'old', 'assets'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'new'));
  fs.writeFileSync(from, '# original');
  const grants = new PathGrants();
  for (const file of [from, to]) {
    grants.grant(file, { access: ['read', 'write'] });
    authorizeDocumentAssets(grants, file);
  }
  const run = (content) => prepareSaveAsAssets({ from, to, content }, { allows: (p, access) => grants.allows(p, access) });
  return { dir, from, to, grants, run };
}

test('image destinations include references and HTML while code and escaped examples remain byte-identical', () => {
  const content = [
    '![alt](assets/a(1).png "a title")',
    '![reference][picture]',
    '[picture]: <assets/a b.png> "title"',
    '<img alt="a" src="assets/a&amp;b.png" width="30">',
    '`![code](leave.png)`',
    '```md', '![code](leave.png)', '```',
    '    ![indented](leave.png)',
    '\\![escaped](leave.png)',
  ].join('\n');
  assert.deepEqual(references(content).map((item) => item.value), [
    'assets/a(1).png', 'assets/a b.png', 'assets/a&amp;b.png',
  ]);
  const updated = rewrite(content, [{ value: 'assets/a(1).png', replacement: 'assets/copied.png' }]);
  assert.equal(updated, content.replace('assets/a(1).png', 'assets/copied.png'));
});

test('unfinished Markdown image syntax is preserved as ordinary text', () => {
  const content = '![unfinished](missing.png\n\n![valid](ok.png "title")';
  assert.deepEqual(references(content).map((item) => item.value), ['ok.png']);
});

test('list and quote code fences stay untouched while real images inside lists are relocated', () => {
  const content = [
    '> ```md', '> ![example](keep.png)', '> ```',
    '- list', '    ![real](copy.png)',
    '    ```md', '    ![example](keep.png)', '    ```',
    '', '![outside](outside.png)',
  ].join('\n');
  assert.deepEqual(references(content).map((item) => item.value), ['copy.png', 'outside.png']);
});

test('save as copies local images, preserves remote URLs, and works after reopening under new path grants', async (t) => {
  const { from, to, run } = fixture(t);
  const bytes = Buffer.from('image fixture');
  fs.writeFileSync(path.join(path.dirname(from), 'assets', '图 & (1).png'), bytes);
  const content = '![图](assets/%E5%9B%BE%20%26%20%281%29.png)\n![remote](https://example.org/a.png)';
  const result = await run(content);
  assert.equal(result.ok, true, result.error);
  const rel = references(result.content)[0].value;
  assert.match(rel, /^assets\/inkflow-[a-f0-9]{64}\.png$/);
  assert.deepEqual(fs.readFileSync(path.join(path.dirname(to), rel)), bytes);
  assert.ok(result.content.includes('https://example.org/a.png'));
  const reopened = new PathGrants();
  authorizeDocumentAssets(reopened, to);
  assert.equal(reopened.allows(path.join(path.dirname(to), rel), 'asset'), true);
  assert.equal(fs.readFileSync(from, 'utf8'), '# original');
  assert.equal(fs.existsSync(to), false, 'preparation must not write the document');
  assert.deepEqual(await run(content), result, 'repeated preparation reuses identical assets');
});

test('reference-style and HTML entity image paths are copied correctly', async (t) => {
  const { from, run } = fixture(t);
  fs.writeFileSync(path.join(path.dirname(from), 'assets', 'a&b.png'), 'image');
  const result = await run('![pic][id]\n[id]: <assets/a&b.png>\n<img src="assets/a&amp;b.png">');
  assert.equal(result.ok, true, result.error);
  assert.equal(result.replacements.length, 2);
  assert.equal(result.replacements[0].replacement, result.replacements[1].replacement);
});

test('missing images and unauthorized references stop save-as preparation without overwriting files', async (t) => {
  const { to, run } = fixture(t);
  fs.writeFileSync(to, 'existing target');
  assert.equal((await run('![missing](assets/missing.png)')).ok, false);
  assert.equal((await run('![private](../../private.png)')).ok, false);
  assert.equal(fs.readFileSync(to, 'utf8'), 'existing target');
});

test('same-named destination assets with different contents are preserved', async (t) => {
  const { from, to, run } = fixture(t);
  const bytes = Buffer.from('source image');
  fs.writeFileSync(path.join(path.dirname(from), 'assets', 'a.png'), bytes);
  const name = `inkflow-${crypto.createHash('sha256').update(bytes).digest('hex')}.png`;
  fs.mkdirSync(path.join(path.dirname(to), 'assets'));
  const existing = path.join(path.dirname(to), 'assets', name);
  fs.writeFileSync(existing, 'unrelated');
  assert.equal((await run('![a](assets/a.png)')).ok, false);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'unrelated');
});
