/**
 * Core utility helpers for TurboAI.
 * Pure browser-safe functions with zero external dependencies.
 */

export function generateId(prefix = 'id') {
  const time = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${time}_${rand}`;
}

export function nowMs() {
  if (
    typeof globalThis.performance !== 'undefined' &&
    typeof globalThis.performance.now === 'function'
  ) {
    return globalThis.performance.now();
  }
  return Date.now();
}

export function formatTimestamp(ts) {
  if (!Number.isFinite(ts)) return '';
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit'
    });
  } catch {
    return '';
  }
}

export function clamp(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

export function safeJsonParse(text, fallback = null) {
  if (typeof text !== 'string') return fallback;
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

export function debounce(fn, waitMs = 150) {
  let timerId = null;
  return function debounced(...args) {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
    timerId = setTimeout(() => {
      timerId = null;
      fn.apply(this, args);
    }, waitMs);
  };
}

export function escapeText(str) {
  if (str === null || str === undefined) return '';
  return String(str);
}

export function sanitizeUrl(url) {
  if (typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export async function copyToClipboard(text) {
  const value = escapeText(text);
  if (
    typeof globalThis.navigator !== 'undefined' &&
    globalThis.navigator.clipboard &&
    typeof globalThis.navigator.clipboard.writeText === 'function'
  ) {
    try {
      await globalThis.navigator.clipboard.writeText(value);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  if (typeof globalThis.document === 'undefined') {
    return false;
  }

  const textarea = globalThis.document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  globalThis.document.body.appendChild(textarea);
  textarea.select();

  let copied = false;
  try {
    copied = globalThis.document.execCommand('copy');
  } catch {
    copied = false;
  }
  textarea.remove();
  return copied;
}

/**
 * Parse inline markdown tokens: `code`, **bold**, *italic*, and [label](url).
 */
export function parseInlineTokens(text) {
  const input = escapeText(text);
  if (!input) return [];

  const tokens = [];
  const pattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  let lastIndex = 0;
  let match;

  while ((match = pattern.exec(input)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ type: 'text', value: input.slice(lastIndex, match.index) });
    }

    const segment = match[0];
    if (segment.startsWith('`') && segment.endsWith('`')) {
      tokens.push({ type: 'code', value: segment.slice(1, -1) });
    } else if (segment.startsWith('**') && segment.endsWith('**')) {
      tokens.push({ type: 'strong', value: segment.slice(2, -2) });
    } else if (segment.startsWith('*') && segment.endsWith('*')) {
      tokens.push({ type: 'em', value: segment.slice(1, -1) });
    } else if (segment.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(segment);
      if (linkMatch) {
        const safeHref = sanitizeUrl(linkMatch[2]);
        if (safeHref) {
          tokens.push({ type: 'link', label: linkMatch[1], href: safeHref });
        } else {
          tokens.push({ type: 'text', value: linkMatch[1] });
        }
      } else {
        tokens.push({ type: 'text', value: segment });
      }
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < input.length) {
    tokens.push({ type: 'text', value: input.slice(lastIndex) });
  }

  return tokens;
}

/**
 * Pure lightweight markdown block parser producing structured AST blocks
 * so the UI can safely render via DOM nodes without raw innerHTML injection.
 */
export function parseMarkdownBlocks(markdownText) {
  const normalized = escapeText(markdownText).replace(/\r\n?/g, '\n');
  if (!normalized.trim()) return [];

  const lines = normalized.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    const fenceMatch = /^```([^\n]*)$/.exec(line.trimStart());
    if (fenceMatch) {
      const lang = fenceMatch[1].trim();
      const codeLines = [];
      i += 1;
      let closed = false;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length && lines[i].trimStart().startsWith('```')) {
        closed = true;
        i += 1;
      }
      blocks.push({
        type: 'code',
        lang,
        code: codeLines.join('\n'),
        closed
      });
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i += 1;
      continue;
    }

    // Heading (# through ######)
    const headingMatch = /^(#{1,6})\s+(.+)$/.exec(line);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        tokens: parseInlineTokens(headingMatch[2].trim())
      });
      i += 1;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith('>')) {
      const quoteLines = [];
      while (i < lines.length && lines[i].trimStart().startsWith('>')) {
        quoteLines.push(lines[i].trimStart().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push({
        type: 'blockquote',
        tokens: parseInlineTokens(quoteLines.join(' '))
      });
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(parseInlineTokens(lines[i].replace(/^\s*[-*+]\s+/, '')));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: false, items });
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(parseInlineTokens(lines[i].replace(/^\s*\d+\.\s+/, '')));
        i += 1;
      }
      blocks.push({ type: 'list', ordered: true, items });
      continue;
    }

    // Paragraph (collect consecutive non-special lines)
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trimStart().startsWith('```') &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !lines[i].trimStart().startsWith('>') &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }

    blocks.push({
      type: 'paragraph',
      tokens: parseInlineTokens(paraLines.join('\n'))
    });
  }

  return blocks;
}
