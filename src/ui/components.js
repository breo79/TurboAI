import { copyToClipboard, parseMarkdownBlocks } from '../core/utils.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * Lightweight DOM element builder.
 */
export function el(tag, attrs = null, ...children) {
  const node = document.createElement(tag);

  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value === undefined || value === null || value === false) continue;

      if (key === 'className') {
        node.className = value;
      } else if (key === 'textContent') {
        node.textContent = value;
      } else if (key === 'dataset' && typeof value === 'object') {
        for (const [dKey, dVal] of Object.entries(value)) {
          node.dataset[dKey] = String(dVal);
        }
      } else if (key.startsWith('on') && typeof value === 'function') {
        node.addEventListener(key.slice(2).toLowerCase(), value);
      } else if (value === true) {
        node.setAttribute(key, '');
      } else {
        node.setAttribute(key, String(value));
      }
    }
  }

  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    if (typeof child === 'string' || typeof child === 'number') {
      node.appendChild(document.createTextNode(String(child)));
    } else {
      node.appendChild(child);
    }
  }

  return node;
}

const ICON_PATHS = {
  sparkle: ['M12 2l2.2 6.2L20.5 10l-6.3 1.8L12 18l-2.2-6.2L3.5 10l6.3-1.8L12 2z'],
  settings: [
    'M12 15.5A3.5 3.5 0 1 0 12 8.5a3.5 3.5 0 0 0 0 7z',
    'M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 0 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 0 1-4 0v-.2a1.7 1.7 0 0 0-1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 0 1 0-4h.2a1.7 1.7 0 0 0 1.5-1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3h.1a1.7 1.7 0 0 0 1-1.5V3a2 2 0 0 1 4 0v.2a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8v.1a1.7 1.7 0 0 0 1.5 1H21a2 2 0 0 1 0 4h-.2a1.7 1.7 0 0 0-1.5 1z'
  ],
  chat: ['M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z'],
  close: ['M18 6L6 18', 'M6 6l12 12'],
  copy: [
    'M9 9h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V11a2 2 0 0 1 2-2z',
    'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1'
  ],
  check: ['M20 6L9 17l-5-5'],
  eye: [
    'M1 12s4-7 11-7 11 7 11 7-4 7-11 7-11-7-11-7z',
    'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z'
  ],
  eyeOff: [
    'M17.94 17.94A10.9 10.9 0 0 1 12 19c-7 0-11-7-11-7a21.8 21.8 0 0 1 5.06-5.94',
    'M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 7 11 7a21.8 21.8 0 0 1-2.16 3.19',
    'M1 1l22 22'
  ],
  refresh: [
    'M23 4v6h-6',
    'M1 20v-6h6',
    'M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15'
  ],
  trash: [
    'M3 6h18',
    'M8 6V4h8v2',
    'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6'
  ],
  send: ['M22 2L11 13', 'M22 2l-7 20-4-9-9-4 20-7z'],
  stop: ['M6 6h12v12H6z'],
  teacher: ['M22 10L12 5 2 10l10 5 10-5z', 'M6 12v5c3 2 9 2 12 0v-5'],
  warning: ['M12 9v4', 'M12 17h.01', 'M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z']
};

export function createIcon(name, size = 16) {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const paths = ICON_PATHS[name] || [];
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

function renderInlineNodes(tokens) {
  const fragment = document.createDocumentFragment();
  for (const token of tokens) {
    if (token.type === 'text') {
      fragment.appendChild(document.createTextNode(token.value));
    } else if (token.type === 'code') {
      fragment.appendChild(el('code', { className: 'ta-inline-code', textContent: token.value }));
    } else if (token.type === 'strong') {
      fragment.appendChild(el('strong', { textContent: token.value }));
    } else if (token.type === 'em') {
      fragment.appendChild(el('em', { textContent: token.value }));
    } else if (token.type === 'link') {
      fragment.appendChild(
        el('a', {
          className: 'ta-link',
          href: token.href,
          target: '_blank',
          rel: 'noopener noreferrer',
          textContent: token.label
        })
      );
    }
  }
  return fragment;
}

/**
 * Safely render markdown text into Shadow DOM nodes with copyable code blocks.
 */
export function renderMarkdown(text) {
  const container = el('div', { className: 'ta-markdown' });
  const blocks = parseMarkdownBlocks(text);

  if (blocks.length === 0) {
    container.appendChild(el('p', { textContent: text || '' }));
    return container;
  }

  for (const block of blocks) {
    if (block.type === 'code') {
      const copyBtn = el(
        'button',
        {
          type: 'button',
          className: 'ta-code-copy',
          title: 'Copy code'
        },
        createIcon('copy', 13),
        el('span', { textContent: 'Copy' })
      );

      copyBtn.addEventListener('click', async () => {
        const ok = await copyToClipboard(block.code);
        copyBtn.replaceChildren(
          createIcon(ok ? 'check' : 'warning', 13),
          el('span', { textContent: ok ? 'Copied!' : 'Failed' })
        );
        setTimeout(() => {
          copyBtn.replaceChildren(
            createIcon('copy', 13),
            el('span', { textContent: 'Copy' })
          );
        }, 1600);
      });

      const codeWrap = el(
        'div',
        { className: 'ta-code-block' },
        el(
          'div',
          { className: 'ta-code-header' },
          el('span', { className: 'ta-code-lang', textContent: block.lang || 'code' }),
          copyBtn
        ),
        el('pre', { className: 'ta-code-pre' }, el('code', { textContent: block.code }))
      );
      container.appendChild(codeWrap);
    } else if (block.type === 'heading') {
      const tag = `h${Math.min(6, Math.max(1, block.level))}`;
      const heading = el(tag, { className: 'ta-md-heading' });
      heading.appendChild(renderInlineNodes(block.tokens));
      container.appendChild(heading);
    } else if (block.type === 'blockquote') {
      const quote = el('blockquote', { className: 'ta-md-quote' });
      quote.appendChild(renderInlineNodes(block.tokens));
      container.appendChild(quote);
    } else if (block.type === 'list') {
      const listEl = el(block.ordered ? 'ol' : 'ul', { className: 'ta-md-list' });
      for (const itemTokens of block.items) {
        const li = el('li');
        li.appendChild(renderInlineNodes(itemTokens));
        listEl.appendChild(li);
      }
      container.appendChild(listEl);
    } else if (block.type === 'paragraph') {
      const p = el('p', { className: 'ta-md-p' });
      p.appendChild(renderInlineNodes(block.tokens));
      container.appendChild(p);
    }
  }

  return container;
}

/**
 * Accessible toggle switch row for settings.
 */
export function createToggle({ id, label, description = '', checked = false, onChange }) {
  const input = el('input', {
    id,
    type: 'checkbox',
    className: 'ta-switch-input',
    checked: Boolean(checked)
  });

  if (typeof onChange === 'function') {
    input.addEventListener('change', () => onChange(input.checked));
  }

  const row = el(
    'label',
    { className: 'ta-toggle-row', for: id },
    el(
      'div',
      { className: 'ta-toggle-text' },
      el('div', { className: 'ta-toggle-label', textContent: label }),
      description ? el('div', { className: 'ta-toggle-desc', textContent: description }) : null
    ),
    el(
      'span',
      { className: 'ta-switch' },
      input,
      el('span', { className: 'ta-switch-track' })
    )
  );

  return {
    element: row,
    input,
    setChecked(next) {
      input.checked = Boolean(next);
    }
  };
}

export const UI_STYLES = `
:host {
  all: initial;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  color: #e6edf7;
  font-size: 13px;
  line-height: 1.45;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.ta-launcher {
  position: fixed;
  right: 18px;
  bottom: 18px;
  z-index: 999998;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 10px 15px;
  border: 1px solid rgba(133, 152, 255, 0.35);
  border-radius: 999px;
  background: linear-gradient(135deg, #4c5fd5 0%, #3849b8 100%);
  color: #ffffff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(10, 14, 30, 0.42);
  transition: transform 0.14s ease, box-shadow 0.14s ease;
}

.ta-launcher:hover {
  transform: translateY(-1px);
  box-shadow: 0 10px 28px rgba(10, 14, 30, 0.55);
}

.ta-launcher-badge {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 999px;
  background: rgba(251, 191, 36, 0.22);
  color: #fde68a;
  border: 1px solid rgba(251, 191, 36, 0.45);
}

.ta-panel {
  position: fixed;
  top: 14px;
  right: 14px;
  bottom: 14px;
  width: min(440px, calc(100vw - 28px));
  z-index: 999999;
  display: flex;
  flex-direction: column;
  background: #141824;
  color: #e6edf7;
  border: 1px solid #2b3348;
  border-radius: 14px;
  box-shadow: 0 18px 48px rgba(0, 0, 0, 0.58);
  overflow: hidden;
}

.ta-panel.ta-hidden,
.ta-hidden {
  display: none !important;
}

.ta-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 11px 14px;
  background: #1b2132;
  border-bottom: 1px solid #2b3348;
}

.ta-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 14px;
  color: #ffffff;
}

.ta-brand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 26px;
  height: 26px;
  border-radius: 8px;
  background: linear-gradient(135deg, #5c72f0, #3f51c4);
  color: #fff;
}

.ta-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ta-tabs {
  display: inline-flex;
  background: #111521;
  border: 1px solid #2b3348;
  border-radius: 8px;
  padding: 2px;
}

.ta-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 10px;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: #9ba7c2;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ta-tab.ta-active {
  background: #4c5fd5;
  color: #ffffff;
}

.ta-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 6px 8px;
  border: 1px solid #2b3348;
  border-radius: 8px;
  background: #20273b;
  color: #cbd5e8;
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}

.ta-icon-btn:hover:not(:disabled) {
  background: #2a334d;
  color: #ffffff;
}

.ta-icon-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.ta-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.ta-view {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

/* Badges & Notices */
.ta-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: #222a40;
  color: #c7d2ea;
  border: 1px solid #323d5c;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.ta-pill-teacher {
  background: rgba(251, 191, 36, 0.14);
  color: #fcd34d;
  border-color: rgba(251, 191, 36, 0.35);
}

.ta-pill-warn {
  background: rgba(248, 113, 113, 0.14);
  color: #fca5a5;
  border-color: rgba(248, 113, 113, 0.35);
  cursor: pointer;
}

.ta-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 9px 11px;
  border-radius: 8px;
  font-size: 12px;
  border: 1px solid #2b3348;
  background: #1a2030;
  color: #b7c3db;
}

.ta-notice-warn {
  background: rgba(245, 158, 11, 0.12);
  border-color: rgba(245, 158, 11, 0.38);
  color: #fde68a;
}

.ta-notice-info {
  background: rgba(76, 95, 213, 0.14);
  border-color: rgba(92, 114, 240, 0.35);
  color: #c7d2fe;
}

.ta-notice-error {
  background: rgba(239, 68, 68, 0.14);
  border-color: rgba(239, 68, 68, 0.4);
  color: #fecaca;
}

/* Chat view */
.ta-chat-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid #252c3f;
  background: #171c2a;
}

.ta-chat-bar-left {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}

.ta-chat-messages {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.ta-empty-state {
  margin: auto 0;
  padding: 18px 14px;
  text-align: center;
  color: #a6b2cc;
}

.ta-empty-title {
  font-size: 15px;
  font-weight: 700;
  color: #ffffff;
  margin-bottom: 6px;
}

.ta-starters {
  display: flex;
  flex-direction: column;
  gap: 7px;
  margin-top: 14px;
}

.ta-starter-btn {
  padding: 8px 11px;
  border-radius: 9px;
  border: 1px solid #2d364f;
  background: #1b2234;
  color: #dbe4f5;
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ta-starter-btn:hover {
  border-color: #5c72f0;
  background: #212a42;
}

.ta-msg {
  display: flex;
  flex-direction: column;
  gap: 4px;
  max-width: 94%;
}

.ta-msg-user {
  align-self: flex-end;
}

.ta-msg-assistant,
.ta-msg-error {
  align-self: flex-start;
  width: 100%;
}

.ta-bubble {
  padding: 10px 12px;
  border-radius: 12px;
  word-break: break-word;
}

.ta-msg-user .ta-bubble {
  background: #4254c4;
  color: #ffffff;
  border-bottom-right-radius: 4px;
  white-space: pre-wrap;
}

.ta-msg-assistant .ta-bubble {
  background: #1c2233;
  border: 1px solid #2b3348;
  border-bottom-left-radius: 4px;
}

.ta-msg-error .ta-bubble {
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.4);
  color: #fecaca;
}

.ta-msg-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
  color: #7f8ca8;
  padding: 0 4px;
}

.ta-loading-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 9px 12px;
  border-radius: 10px;
  background: #1a2030;
  border: 1px solid #2b3348;
  color: #b7c3db;
  font-size: 12px;
}

.ta-dots {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ta-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #7c90ff;
  animation: ta-bounce 1.2s infinite ease-in-out;
}

.ta-dot:nth-child(2) { animation-delay: 0.18s; }
.ta-dot:nth-child(3) { animation-delay: 0.36s; }

@keyframes ta-bounce {
  0%, 80%, 100% { transform: scale(0.65); opacity: 0.5; }
  40% { transform: scale(1); opacity: 1; }
}

.ta-composer {
  padding: 10px 12px;
  border-top: 1px solid #252c3f;
  background: #171c2a;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ta-composer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #93a0bc;
}

.ta-context-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.ta-composer-row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
}

.ta-textarea {
  flex: 1;
  min-height: 38px;
  max-height: 130px;
  resize: none;
  padding: 9px 11px;
  border-radius: 10px;
  border: 1px solid #2e3750;
  background: #101420;
  color: #eef3fc;
  font: inherit;
  outline: none;
}

.ta-textarea:focus {
  border-color: #5c72f0;
}

.ta-send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 38px;
  padding: 0 13px;
  border: none;
  border-radius: 10px;
  background: #4c5fd5;
  color: #ffffff;
  font: inherit;
  font-weight: 600;
  cursor: pointer;
}

.ta-send-btn:hover:not(:disabled) {
  background: #5b6ee4;
}

.ta-send-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

/* Markdown & code blocks */
.ta-markdown > *:first-child { margin-top: 0; }
.ta-markdown > *:last-child { margin-bottom: 0; }
.ta-md-p { margin: 0 0 8px 0; white-space: pre-wrap; }
.ta-md-heading { margin: 10px 0 6px 0; font-size: 14px; font-weight: 700; color: #ffffff; }
.ta-md-list { margin: 4px 0 8px 0; padding-left: 20px; }
.ta-md-list li { margin-bottom: 3px; }
.ta-md-quote {
  margin: 6px 0;
  padding: 4px 10px;
  border-left: 3px solid #5c72f0;
  background: rgba(92, 114, 240, 0.08);
  color: #cbd5e8;
}
.ta-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 5px;
  background: #101420;
  border: 1px solid #2c354d;
  color: #a5b4fc;
}
.ta-link {
  color: #93c5fd;
  text-decoration: underline;
}
.ta-code-block {
  margin: 8px 0;
  border-radius: 9px;
  border: 1px solid #2b344b;
  background: #0e121c;
  overflow: hidden;
}
.ta-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 5px 10px;
  background: #181f30;
  border-bottom: 1px solid #273046;
  font-size: 11px;
  color: #93a0bc;
}
.ta-code-lang {
  text-transform: lowercase;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
}
.ta-code-copy {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  border-radius: 5px;
  border: 1px solid #303a54;
  background: #20283d;
  color: #dce4f5;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.ta-code-copy:hover {
  background: #2b3550;
}
.ta-code-pre {
  margin: 0;
  padding: 10px;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.45;
  color: #e2e8f0;
}

/* Settings view */
.ta-settings-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.ta-section {
  display: flex;
  flex-direction: column;
  gap: 11px;
  padding: 13px;
  border-radius: 11px;
  background: #181e2d;
  border: 1px solid #283147;
}

.ta-section-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ta-section-title {
  font-size: 13px;
  font-weight: 700;
  color: #ffffff;
  margin: 0;
}

.ta-autosave {
  font-size: 11px;
  color: #86efac;
}

.ta-field {
  display: flex;
  flex-direction: column;
  gap: 5px;
}

.ta-field-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.ta-label {
  font-size: 12px;
  font-weight: 600;
  color: #cbd5e8;
}

.ta-hint {
  font-size: 11px;
  color: #8e9bb8;
}

.ta-input-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ta-input,
.ta-select {
  width: 100%;
  padding: 7px 10px;
  border-radius: 8px;
  border: 1px solid #2e3852;
  background: #101420;
  color: #eef3fc;
  font: inherit;
  outline: none;
}

.ta-input:focus,
.ta-select:focus {
  border-color: #5c72f0;
}

.ta-input:disabled,
.ta-select:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.ta-range {
  width: 100%;
  accent-color: #5c72f0;
}

.ta-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 9px;
  background: #121725;
  border: 1px solid #262f45;
  cursor: pointer;
}

.ta-toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ta-toggle-label {
  font-weight: 600;
  color: #f1f5f9;
}

.ta-toggle-desc {
  font-size: 11px;
  color: #93a0bc;
}

.ta-switch {
  position: relative;
  display: inline-block;
  width: 38px;
  height: 22px;
  flex-shrink: 0;
}

.ta-switch-input {
  position: absolute;
  opacity: 0;
  width: 0;
  height: 0;
}

.ta-switch-track {
  position: absolute;
  inset: 0;
  border-radius: 999px;
  background: #333e59;
  transition: background 0.16s ease;
}

.ta-switch-track::after {
  content: "";
  position: absolute;
  top: 3px;
  left: 3px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.16s ease;
}

.ta-switch-input:checked + .ta-switch-track {
  background: #4c5fd5;
}

.ta-switch-input:checked + .ta-switch-track::after {
  transform: translateX(16px);
}
`;
