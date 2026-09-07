'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { fileURLToPath } = require('node:url');
const { parseDocument } = require('htmlparser2');
const { references, rewrite } = require('../renderer/js/save-as-assets');
const { MAX_DOCUMENT_BYTES } = require('./document-files');

const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);
const MAX_ASSET_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 100 * 1024 * 1024;

function decodeReference(value) {
  const unescaped = value.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\]\\^_`{|}~])/g, '$1');
  // Decode character references using the same HTML parser as the export path.
  const encoded = unescaped.replace(/"/g, '&quot;');
  return parseDocument(`<img src="${encoded}">`).children[0].attribs.src;
}

async function prepareSaveAsAssets({ from, to, content }, { allows, fsPromises = fs.promises } = {}) {
  if (typeof from !== 'string' || typeof to !== 'string' || !path.isAbsolute(from) || !path.isAbsolute(to)
    || typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > MAX_DOCUMENT_BYTES) {
    return { ok: false, error: '另存为参数无效' };
  }
  if (!allows || !allows(from, 'read') || !allows(to, 'write')) return { ok: false, error: '文稿路径未授权' };
  if (path.dirname(from) === path.dirname(to)) return { ok: true, content, replacements: [] };

  const replacements = [];
  const copied = new Map();
  let total = 0;
  try {
    const spans = references(content);
    if (spans.length > 500) throw new Error('图片引用超过 500 个，请分批整理文稿');
    for (const span of spans) {
      const decoded = decodeReference(span.value);
      if (!decoded || /^(?:https?:|data:|blob:|#|\/\/)/i.test(decoded)) continue;
      if (/^[a-z][a-z\d+.-]*:/i.test(decoded) && !/^file:/i.test(decoded) && !/^[a-z]:[\\/]/i.test(decoded)) {
        throw new Error(`不支持的图片地址：${span.value}`);
      }
      const suffixIndex = decoded.search(/[?#]/);
      const suffix = suffixIndex < 0 ? '' : decoded.slice(suffixIndex);
      const rawPath = suffixIndex < 0 ? decoded : decoded.slice(0, suffixIndex);
      const source = /^file:/i.test(rawPath)
        ? fileURLToPath(rawPath)
        : path.resolve(path.dirname(from), decodeURIComponent(rawPath));
      if (!allows(source, 'asset')) throw new Error(`图片未获读取授权：${span.value}`);
      const ext = path.extname(source).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext)) throw new Error(`不支持的本地图片：${span.value}`);
      let relPath = copied.get(source);
      if (!relPath) {
        // Read only the validated size through an open descriptor, not an unbounded readFile.
        const handle = await fsPromises.open(source, 'r');
        let bytes;
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > MAX_ASSET_BYTES || total + stat.size > MAX_TOTAL_BYTES) {
            throw new Error(`图片过大或总量超过限制：${span.value}`);
          }
          bytes = Buffer.alloc(stat.size);
          let offset = 0;
          while (offset < bytes.length) {
            const read = await handle.read(bytes, offset, bytes.length - offset, offset);
            if (!read.bytesRead) throw new Error(`图片在读取时发生变化：${span.value}`);
            offset += read.bytesRead;
          }
          const probe = await handle.read(Buffer.alloc(1), 0, 1, offset);
          if (probe.bytesRead) throw new Error(`图片在读取时发生变化：${span.value}`);
        } finally { await handle.close(); }
        total += bytes.length;
        const name = `inkflow-${crypto.createHash('sha256').update(bytes).digest('hex')}${ext}`;
        relPath = `assets/${name}`;
        const target = path.join(path.dirname(to), 'assets', name);
        if (!allows(target, 'write')) throw new Error('目标图片目录未授权');
        await fsPromises.mkdir(path.dirname(target), { recursive: true });
        try {
          const existing = await fsPromises.open(target, 'r');
          try {
            const stat = await existing.stat();
            if (!stat.isFile() || stat.size !== bytes.length) throw new Error('目标图片名称冲突，已保留原文件');
            const buffer = Buffer.alloc(bytes.length);
            let offset = 0;
            while (offset < buffer.length) {
              const read = await existing.read(buffer, offset, buffer.length - offset, offset);
              if (!read.bytesRead) throw new Error('目标图片在读取时发生变化');
              offset += read.bytesRead;
            }
            const probe = await existing.read(Buffer.alloc(1), 0, 1, offset);
            if (probe.bytesRead || !buffer.equals(bytes)) throw new Error('目标图片名称冲突，已保留原文件');
          } finally { await existing.close(); }
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
          // Publish a complete, durable file exclusively; interrupted copies
          // cannot leave a partial file under the content-addressed final name.
          const temp = `${target}.tmp-${crypto.randomBytes(8).toString('hex')}`;
          try {
            const output = await fsPromises.open(temp, 'wx', 0o600);
            try { await output.writeFile(bytes); await output.sync(); }
            finally { await output.close(); }
            await fsPromises.link(temp, target);
          } finally { await fsPromises.unlink(temp).catch(() => {}); }
          try {
            const directory = await fsPromises.open(path.dirname(target), 'r');
            try { await directory.sync(); } finally { await directory.close(); }
          } catch { /* Directory fsync is not available on every platform. */ }
        }
        copied.set(source, relPath);
      }
      replacements.push({ value: span.value, replacement: relPath + suffix });
    }
    return { ok: true, content: rewrite(content, replacements), replacements };
  } catch (error) {
    return { ok: false, error: `无法随文稿保存图片：${error.message}` };
  }
}

module.exports = { prepareSaveAsAssets };
