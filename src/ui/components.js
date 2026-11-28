import { copyToClipboard, parseMarkdownBlocks } from '../core/utils.js';
import { isScratchblocksLanguage } from '../features/scratchblocks.js';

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
 * Render a single parsed Markdown AST block into a DOM element (plus optional
 * interactive controller for Scratchblocks diagrams).
 */
export function renderMarkdownBlock(
  block,
  { scratchblocksRenderer = null, isStreaming = false, containerWidth = 340, shadowRoot = null } = {}
) {
  if (!block) {
    return { element: el('div'), blockController: null };
  }

  if (block.type === 'code') {
    if (scratchblocksRenderer && isScratchblocksLanguage(block.lang)) {
      const sbCtrl = scratchblocksRenderer.createBlockElement(block.code, {
        closed: block.closed !== false,
        isStreaming,
        containerWidth,
        shadowRoot
      });
      return { element: sbCtrl.element, blockController: sbCtrl };
    }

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
    return { element: codeWrap, blockController: null };
  }

  if (block.type === 'heading') {
    const tag = `h${Math.min(6, Math.max(1, block.level))}`;
    const heading = el(tag, { className: 'ta-md-heading' });
    heading.appendChild(renderInlineNodes(block.tokens));
    return { element: heading, blockController: null };
  }

  if (block.type === 'blockquote') {
    const quote = el('blockquote', { className: 'ta-md-quote' });
    quote.appendChild(renderInlineNodes(block.tokens));
    return { element: quote, blockController: null };
  }

  if (block.type === 'list') {
    const listEl = el(block.ordered ? 'ol' : 'ul', { className: 'ta-md-list' });
    for (const itemTokens of block.items) {
      const li = el('li');
      li.appendChild(renderInlineNodes(itemTokens));
      listEl.appendChild(li);
    }
    return { element: listEl, blockController: null };
  }

  const p = el('p', { className: 'ta-md-p' });
  p.appendChild(renderInlineNodes(block.tokens));
  return { element: p, blockController: null };
}

/**
 * Safely render markdown text into Shadow DOM nodes with copyable code blocks
 * and optional visual Scratchblocks rendering.
 */
export function renderMarkdown(text, options = {}) {
  const container = el('div', { className: 'ta-markdown' });
  const blocks = parseMarkdownBlocks(text);

  if (blocks.length === 0) {
    container.appendChild(el('p', { textContent: text || '' }));
    return container;
  }

  for (const block of blocks) {
    const { element } = renderMarkdownBlock(block, options);
    container.appendChild(element);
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
  font-family: "Helvetica Neue", Helvetica, Arial, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
  color: #e8e8e8;
  font-size: 13px;
  line-height: 1.48;
}

*, *::before, *::after {
  box-sizing: border-box;
}

.ta-launcher {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 999998;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 8px 14px;
  border: 1px solid #ff6b6b;
  border-radius: 999px;
  background: #ff4c4c;
  color: #ffffff;
  font: inherit;
  font-size: 12.5px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 4px 14px rgba(0, 0, 0, 0.45);
  transition: background 0.14s ease, transform 0.14s ease;
}

.ta-launcher:hover {
  background: #e53e3e;
  transform: translateY(-1px);
}

.ta-launcher-badge {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 999px;
  background: rgba(0, 0, 0, 0.25);
  color: #ffe58f;
  border: 1px solid rgba(255, 229, 143, 0.45);
}

.ta-panel {
  position: fixed;
  top: 54px;
  left: calc(100vw - 434px);
  width: 420px;
  height: 600px;
  z-index: 999999;
  display: flex;
  flex-direction: column;
  background: #1e1e1e;
  color: #e8e8e8;
  border: 1px solid #383838;
  border-radius: 10px;
  box-shadow: 0 12px 36px rgba(0, 0, 0, 0.6);
  overflow: hidden;
}

.ta-panel.ta-dragging,
.ta-panel.ta-resizing {
  user-select: none;
}

.ta-panel.ta-dragging .ta-header {
  cursor: grabbing;
}

.ta-panel.ta-hidden,
.ta-hidden {
  display: none !important;
}

/* Resize handles */
.ta-resize-left {
  position: absolute;
  top: 42px;
  left: 0;
  bottom: 12px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
}

.ta-resize-right {
  position: absolute;
  top: 42px;
  right: 0;
  bottom: 12px;
  width: 5px;
  cursor: ew-resize;
  z-index: 4;
}

.ta-resize-bottom {
  position: absolute;
  left: 12px;
  right: 14px;
  bottom: 0;
  height: 5px;
  cursor: ns-resize;
  z-index: 4;
}

.ta-resize-bl {
  position: absolute;
  left: 0;
  bottom: 0;
  width: 12px;
  height: 12px;
  cursor: nesw-resize;
  z-index: 5;
}

.ta-resize-br {
  position: absolute;
  right: 0;
  bottom: 0;
  width: 14px;
  height: 14px;
  cursor: nwse-resize;
  z-index: 5;
}

.ta-resize-br::after {
  content: "";
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 7px;
  height: 7px;
  border-right: 2px solid #595959;
  border-bottom: 2px solid #595959;
}

.ta-resize-br:hover::after {
  border-color: #ff4c4c;
}

/* Header matching TurboWarp Dark bar */
.ta-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  background: #252525;
  border-bottom: 1px solid #333333;
  cursor: grab;
  flex-shrink: 0;
  touch-action: none;
}

.ta-brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 700;
  font-size: 13.5px;
  color: #ffffff;
  pointer-events: none;
}

.ta-brand-icon {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: #ff4c4c;
  color: #ffffff;
}

.ta-header-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ta-tabs {
  display: inline-flex;
  background: #181818;
  border: 1px solid #333333;
  border-radius: 7px;
  padding: 2px;
}

.ta-tab {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 4px 10px;
  border: none;
  border-radius: 5px;
  background: transparent;
  color: #a3a3a3;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ta-tab:hover:not(.ta-active) {
  color: #e8e8e8;
}

.ta-tab.ta-active {
  background: rgba(255, 76, 76, 0.16);
  color: #ff6b6b;
  box-shadow: inset 0 0 0 1px rgba(255, 76, 76, 0.45);
}

.ta-icon-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 8px;
  border: 1px solid #3a3a3a;
  border-radius: 6px;
  background: #2c2c2c;
  color: #d4d4d4;
  font: inherit;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}

.ta-icon-btn:hover:not(:disabled) {
  background: #363636;
  border-color: #4a4a4a;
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

/* Custom subtle dark scrollbars */
.ta-chat-messages::-webkit-scrollbar,
.ta-settings-scroll::-webkit-scrollbar,
.ta-code-pre::-webkit-scrollbar {
  width: 7px;
  height: 7px;
}

.ta-chat-messages::-webkit-scrollbar-track,
.ta-settings-scroll::-webkit-scrollbar-track,
.ta-code-pre::-webkit-scrollbar-track {
  background: transparent;
}

.ta-chat-messages::-webkit-scrollbar-thumb,
.ta-settings-scroll::-webkit-scrollbar-thumb,
.ta-code-pre::-webkit-scrollbar-thumb {
  background: #3b3b3b;
  border-radius: 999px;
}

.ta-chat-messages::-webkit-scrollbar-thumb:hover,
.ta-settings-scroll::-webkit-scrollbar-thumb:hover,
.ta-code-pre::-webkit-scrollbar-thumb:hover {
  background: #525252;
}

/* Badges & Notices */
.ta-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 600;
  background: #2b2b2b;
  color: #d4d4d4;
  border: 1px solid #3c3c3c;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}

.ta-pill:hover {
  border-color: #555555;
  color: #ffffff;
}

.ta-pill-teacher {
  background: rgba(245, 158, 11, 0.14);
  color: #fcd34d;
  border-color: rgba(245, 158, 11, 0.35);
  cursor: default;
}

.ta-pill-teacher:hover {
  border-color: rgba(245, 158, 11, 0.35);
  color: #fcd34d;
}

.ta-pill-warn {
  background: rgba(255, 76, 76, 0.14);
  color: #ff9999;
  border-color: rgba(255, 76, 76, 0.45);
}

.ta-pill-warn:hover {
  border-color: #ff4c4c;
  color: #ffb3b3;
}

.ta-notice {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 6px;
  font-size: 12px;
  border: 1px solid #353535;
  background: #171717;
  color: #b5b5b5;
}

.ta-notice-warn {
  background: rgba(245, 158, 11, 0.1);
  border-color: rgba(245, 158, 11, 0.35);
  color: #fde68a;
}

.ta-notice-info {
  background: rgba(255, 255, 255, 0.04);
  border-color: #3d3d3d;
  color: #d4d4d4;
}

.ta-notice-error {
  background: rgba(255, 76, 76, 0.12);
  border-color: rgba(255, 76, 76, 0.4);
  color: #ffb4b4;
}

/* Chat view */
.ta-chat-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 7px 12px;
  border-bottom: 1px solid #2e2e2e;
  background: #212121;
  flex-shrink: 0;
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
  padding: 12px 13px;
  display: flex;
  flex-direction: column;
  gap: 11px;
  background: #1e1e1e;
}

.ta-empty-state {
  margin: auto 0;
  padding: 16px 12px;
  text-align: center;
  color: #a3a3a3;
}

.ta-empty-title {
  font-size: 14px;
  font-weight: 700;
  color: #ffffff;
  margin-bottom: 5px;
}

.ta-starters {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 13px;
}

.ta-starter-btn {
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid #343434;
  background: #252525;
  color: #e0e0e0;
  font: inherit;
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.ta-starter-btn:hover {
  border-color: #ff4c4c;
  background: #2b2b2b;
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
  padding: 9px 12px;
  border-radius: 9px;
  word-break: break-word;
}

.ta-msg-user .ta-bubble {
  background: #b83232;
  border: 1px solid #d14343;
  color: #ffffff;
  border-bottom-right-radius: 3px;
  white-space: pre-wrap;
}

.ta-msg-assistant .ta-bubble {
  background: #252525;
  border: 1px solid #343434;
  border-bottom-left-radius: 3px;
  color: #eaeaea;
}

.ta-msg-error .ta-bubble {
  background: rgba(255, 76, 76, 0.12);
  border: 1px solid rgba(255, 76, 76, 0.42);
  color: #ffb8b8;
}

.ta-msg-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  font-size: 11px;
  color: #8c8c8c;
  padding: 0 3px;
}

.ta-msg-user .ta-msg-meta {
  justify-content: flex-end;
}

.ta-meta-tag {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  background: #2c2c2c;
  border: 1px solid #3c3c3c;
  color: #cccccc;
}

.ta-meta-tag-stopped {
  background: rgba(245, 158, 11, 0.14);
  border-color: rgba(245, 158, 11, 0.38);
  color: #fcd34d;
}

.ta-meta-tag-verified {
  background: rgba(34, 197, 94, 0.14);
  border-color: rgba(34, 197, 94, 0.38);
  color: #86efac;
}

.ta-meta-tag-failed {
  background: rgba(255, 76, 76, 0.16);
  border-color: rgba(255, 76, 76, 0.45);
  color: #fca5a5;
}

.ta-stream-placeholder {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  color: #b5b5b5;
  font-size: 12px;
}

.ta-stream-caret {
  display: inline-block;
  width: 6px;
  height: 13px;
  margin-left: 3px;
  vertical-align: -2px;
  border-radius: 1px;
  background: #ff4c4c;
  animation: ta-caret 0.9s steps(2, start) infinite;
}

@keyframes ta-caret {
  0%, 49% { opacity: 1; }
  50%, 100% { opacity: 0.15; }
}

.ta-dots {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.ta-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: #ff5c5c;
  animation: ta-bounce 1.15s infinite ease-in-out;
}

.ta-dot:nth-child(2) { animation-delay: 0.16s; }
.ta-dot:nth-child(3) { animation-delay: 0.32s; }

@keyframes ta-bounce {
  0%, 80%, 100% { transform: scale(0.65); opacity: 0.45; }
  40% { transform: scale(1); opacity: 1; }
}

.ta-composer {
  padding: 9px 12px 11px 12px;
  border-top: 1px solid #2e2e2e;
  background: #212121;
  display: flex;
  flex-direction: column;
  gap: 7px;
  flex-shrink: 0;
}

.ta-composer-top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: #9e9e9e;
}

.ta-context-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

.ta-context-check input {
  accent-color: #ff4c4c;
}

.ta-composer-row {
  display: flex;
  align-items: flex-end;
  gap: 7px;
}

.ta-textarea {
  flex: 1;
  min-height: 36px;
  max-height: 130px;
  resize: none;
  padding: 8px 10px;
  border-radius: 7px;
  border: 1px solid #3a3a3a;
  background: #141414;
  color: #f0f0f0;
  font: inherit;
  outline: none;
}

.ta-textarea:focus {
  border-color: #ff4c4c;
}

.ta-send-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 36px;
  padding: 0 12px;
  border: 1px solid #ff6b6b;
  border-radius: 7px;
  background: #ff4c4c;
  color: #ffffff;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  flex-shrink: 0;
}

.ta-send-btn:hover:not(:disabled) {
  background: #e03e3e;
}

.ta-send-btn:disabled {
  opacity: 0.42;
  cursor: not-allowed;
}

.ta-stop-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  height: 36px;
  padding: 0 11px;
  border: 1px solid rgba(255, 76, 76, 0.55);
  border-radius: 7px;
  background: #2b2020;
  color: #ffb3b3;
  font: inherit;
  font-size: 12px;
  font-weight: 700;
  cursor: pointer;
  flex-shrink: 0;
}

.ta-stop-btn:hover {
  background: #3d2424;
  color: #ffffff;
}

/* Markdown & code blocks */
.ta-markdown > *:first-child { margin-top: 0; }
.ta-markdown > *:last-child { margin-bottom: 0; }
.ta-md-p { margin: 0 0 8px 0; white-space: pre-wrap; }
.ta-md-heading { margin: 10px 0 6px 0; font-size: 13.5px; font-weight: 700; color: #ffffff; }
.ta-md-list { margin: 4px 0 8px 0; padding-left: 20px; }
.ta-md-list li { margin-bottom: 3px; }
.ta-md-quote {
  margin: 6px 0;
  padding: 4px 10px;
  border-left: 3px solid #ff4c4c;
  background: rgba(255, 76, 76, 0.08);
  color: #d4d4d4;
}
.ta-inline-code {
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  padding: 1px 5px;
  border-radius: 4px;
  background: #141414;
  border: 1px solid #353535;
  color: #ff9c9c;
}
.ta-link {
  color: #ff8585;
  text-decoration: underline;
}
.ta-code-block {
  margin: 8px 0;
  border-radius: 7px;
  border: 1px solid #343434;
  background: #111111;
  overflow: hidden;
}
.ta-code-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 9px;
  background: #1a1a1a;
  border-bottom: 1px solid #2e2e2e;
  font-size: 11px;
  color: #a3a3a3;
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
  border-radius: 4px;
  border: 1px solid #383838;
  background: #252525;
  color: #e0e0e0;
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.ta-code-copy:hover {
  background: #323232;
  border-color: #525252;
}
.ta-code-pre {
  margin: 0;
  padding: 9px 10px;
  overflow-x: auto;
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 12px;
  line-height: 1.45;
  color: #e6e6e6;
}

/* Scratchblocks visual block cards */
.ta-sb-card {
  margin: 7px 0;
  border-radius: 8px;
  border: 1px solid #3c3c3c;
  background: #171717;
  overflow: hidden;
}
.ta-sb-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 9px;
  background: #202020;
  border-bottom: 1px solid #303030;
}
.ta-sb-title-wrap {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  flex-wrap: wrap;
}
.ta-sb-title {
  font-size: 11px;
  font-weight: 700;
  color: #e5e5e5;
}
.ta-sb-example-badge {
  padding: 1px 6px;
  border-radius: 4px;
  font-size: 10px;
  font-weight: 600;
  background: rgba(76, 151, 255, 0.14);
  border: 1px solid rgba(76, 151, 255, 0.35);
  color: #93c5fd;
}
.ta-sb-actions {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  flex-shrink: 0;
}
.ta-sb-viewport {
  padding: 9px 11px;
  background: #141414;
  overflow-x: auto;
  max-width: 100%;
}
.ta-sb-viewport svg {
  display: block;
  max-width: none;
}
.ta-sb-fallback-note,
.ta-sb-streaming-note {
  padding: 5px 10px;
  font-size: 11px;
  color: #a8a8a8;
  background: #161616;
  border-bottom: 1px solid #282828;
}

/* Settings view */
.ta-settings-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 13px;
  display: flex;
  flex-direction: column;
  gap: 13px;
  background: #1e1e1e;
}

.ta-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 12px;
  border-radius: 8px;
  background: #252525;
  border: 1px solid #333333;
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
  color: #dcdcdc;
}

.ta-hint {
  font-size: 11px;
  color: #9a9a9a;
}

.ta-input-group {
  display: flex;
  align-items: center;
  gap: 6px;
}

.ta-input,
.ta-select {
  width: 100%;
  padding: 6px 9px;
  border-radius: 6px;
  border: 1px solid #3a3a3a;
  background: #141414;
  color: #f0f0f0;
  font: inherit;
  outline: none;
}

.ta-input:focus,
.ta-select:focus {
  border-color: #ff4c4c;
}

.ta-input:disabled,
.ta-select:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}

.ta-range {
  width: 100%;
  accent-color: #ff4c4c;
}

.ta-toggle-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 7px;
  background: #1a1a1a;
  border: 1px solid #323232;
  cursor: pointer;
}

.ta-toggle-text {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.ta-toggle-label {
  font-weight: 600;
  color: #f0f0f0;
}

.ta-toggle-desc {
  font-size: 11px;
  color: #9e9e9e;
}

.ta-switch {
  position: relative;
  display: inline-block;
  width: 36px;
  height: 20px;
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
  background: #424242;
  transition: background 0.16s ease;
}

.ta-switch-track::after {
  content: "";
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  background: #ffffff;
  transition: transform 0.16s ease;
}

.ta-switch-input:checked + .ta-switch-track {
  background: #ff4c4c;
}

.ta-switch-input:checked + .ta-switch-track::after {
  transform: translateX(16px);
}
`;
