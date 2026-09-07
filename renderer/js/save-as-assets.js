(function initSaveAsAssets(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.SaveAsAssets = api;
}(typeof globalThis !== 'undefined' ? globalThis : this, () => {
  'use strict';

  function escaped(text, index) {
    let count = 0;
    while (index > 0 && text[--index] === '\\') count++;
    return count % 2 === 1;
  }

  function maskCode(text) {
    let fence = null;
    let listIndent = 0;
    let masked = text.replace(/[^\n]*(?:\n|$)/g, (line) => {
      const quote = /^(?: {0,3}>[ \t]?)+/.exec(line);
      const quoteDepth = quote ? (quote[0].match(/>/g) || []).length : 0;
      let logical = quote ? line.slice(quote[0].length) : line;
      const indent = (/^ */.exec(logical))[0].length;
      const list = /^ *(?:[-+*]|\d+[.)])[ \t]+/.exec(logical);
      if (fence && (quoteDepth < fence.quoteDepth || (logical.trim() && indent < fence.indent))) fence = null;
      if (list && !fence) { listIndent = list[0].length; logical = logical.slice(listIndent); }
      else {
        if (logical.trim() && indent < listIndent) listIndent = 0;
        if (listIndent && indent >= listIndent) logical = logical.slice(listIndent);
      }
      const marker = /^ {0,3}(`{3,}|~{3,})(.*)/.exec(logical);
      if (fence) {
        if (marker && marker[1][0] === fence.marker[0] && marker[1].length >= fence.marker.length && !marker[2].trim()) fence = null;
        return line.replace(/[^\n]/g, ' ');
      }
      if (marker) {
        fence = { marker: marker[1], quoteDepth, indent: listIndent };
        return line.replace(/[^\n]/g, ' ');
      }
      if (/^(?: {4}|\t)/.test(logical)) return line.replace(/[^\n]/g, ' ');
      return line;
    });
    masked = masked.replace(/<!--[\s\S]*?(?:-->|$)/g, (value) => value.replace(/[^\n]/g, ' '));
    return masked.replace(/(`+)([\s\S]*?)\1(?!`)/g, (value) => value.replace(/[^\n]/g, ' '));
  }

  function destination(text, from) {
    let start = from;
    while (/\s/.test(text[start] || '') && start < text.length) start++;
    if (text[start] === '<') {
      const end = text.indexOf('>', start + 1);
      return end > start ? { start: start + 1, end } : null;
    }
    let depth = 0;
    let end = start;
    for (; end < text.length; end++) {
      const char = text[end];
      if (escaped(text, end)) continue;
      if (char === '(') depth++;
      if (char === ')') { if (depth === 0) break; depth--; }
      if (/\s/.test(char) && depth === 0) break;
    }
    return end > start ? { start, end } : null;
  }

  function normalizeLabel(label) { return label.trim().replace(/\s+/g, ' ').toLowerCase(); }

  function hasInlineClose(text, span) {
    let cursor = span.end + (text[span.end] === '>' ? 1 : 0);
    while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    const quote = text[cursor];
    if (quote === '"' || quote === "'" || quote === '(') {
      const closing = quote === '(' ? ')' : quote;
      cursor++;
      while (cursor < text.length && (text[cursor] !== closing || escaped(text, cursor))) cursor++;
      if (cursor === text.length) return false;
      cursor++;
      while (cursor < text.length && /\s/.test(text[cursor])) cursor++;
    }
    return text[cursor] === ')';
  }

  // Locate destinations, preserving every other byte (including titles and code).
  function references(text) {
    const masked = maskCode(text);
    const spans = [];
    const labels = new Set();
    for (let index = 0; index < masked.length - 1; index++) {
      if (masked[index] !== '!' || masked[index + 1] !== '[' || escaped(masked, index)) continue;
      let end = index + 2;
      let depth = 1;
      for (; end < masked.length; end++) {
        if (escaped(masked, end)) continue;
        if (masked[end] === '[') depth++;
        if (masked[end] === ']') { depth--; if (!depth) break; }
      }
      if (end >= masked.length) continue;
      const label = masked.slice(index + 2, end);
      if (masked[end + 1] === '(') {
        const span = destination(masked, end + 2);
        if (span && hasInlineClose(masked, span)) spans.push(span);
      } else if (masked[end + 1] === '[') {
        const close = masked.indexOf(']', end + 2);
        if (close !== -1) labels.add(normalizeLabel(masked.slice(end + 2, close) || label));
      } else labels.add(normalizeLabel(label));
      index = end;
    }
    for (const match of masked.matchAll(/^ {0,3}\[([^\]\n]+)\]:[ \t]*/gm)) {
      const label = normalizeLabel(match[1]);
      if (!labels.has(label)) continue;
      const span = destination(masked, match.index + match[0].length);
      if (span) { spans.push(span); labels.delete(label); }
    }
    for (const tag of masked.matchAll(/<img\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi)) {
      const src = /\s+src\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag[0]);
      if (!src) continue;
      const value = src[1] ?? src[2] ?? src[3];
      const prefix = src[0].indexOf('=') + 1;
      const offset = src[0].indexOf(value, prefix);
      spans.push({ start: tag.index + src.index + offset, end: tag.index + src.index + offset + value.length, html: true });
    }
    return spans.sort((a, b) => a.start - b.start).map((span) => ({ ...span, value: text.slice(span.start, span.end) }));
  }

  function rewrite(text, replacements) {
    const byValue = new Map(replacements.map((item) => [item.value, item.replacement]));
    let result = text;
    for (const span of references(text).reverse()) {
      if (byValue.has(span.value)) result = result.slice(0, span.start) + byValue.get(span.value) + result.slice(span.end);
    }
    return result;
  }

  return { references, rewrite };
}));
