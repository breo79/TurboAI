import { formatTimestamp, nowMs, parseMarkdownBlocks } from '../core/utils.js';
import { isScratchblocksLanguage } from '../features/scratchblocks.js';
import { createIcon, el, renderMarkdownBlock } from './components.js';

const STARTER_PROMPTS = [
  'How do I make smooth platformer movement with gravity and wall collisions?',
  'Explain how Scratch clones work and common bugs to avoid.',
  'Help me brainstorm a fun boss fight mechanic for a Scratch game.'
];

const STREAM_RENDER_INTERVAL_MS = 50;

function computeBlockRenderKey(block, isStreaming) {
  if (block.type === 'code') {
    if (isScratchblocksLanguage(block.lang)) {
      const state = block.closed === false && isStreaming ? 'streaming' : 'final';
      return `sb:${state}:${block.lang || ''}:${block.code}`;
    }
    return `code:${block.lang || ''}:${block.closed !== false ? 'c' : 'o'}:${block.code}`;
  }
  return `${block.type}:${JSON.stringify(block)}`;
}

/**
 * Lightweight conversational interface supporting live incremental streaming,
 * coalesced Markdown + Scratchblocks reconciliation, resize responsiveness,
 * copyable snippets, and Stop cancellation.
 */
export class ChatView {
  constructor({
    assistant,
    settings,
    providers,
    projectInspector,
    events,
    scratchblocksRenderer = null,
    shadowRoot = null,
    onOpenSettings
  }) {
    this._assistant = assistant;
    this._settings = settings;
    this._providers = providers;
    this._projectInspector = projectInspector;
    this._events = events;
    this._scratchblocksRenderer = scratchblocksRenderer;
    this._shadowRoot = shadowRoot;
    this._onOpenSettings = onOpenSettings;

    this._includeProjectContext = true;
    this._unsubscribers = [];
    this._messageNodes = new Map();
    this._pendingStreamContent = new Map();
    this._streamRafId = null;
    this._resizeRafId = null;
    this._resizeObserver = null;
    this._lastBubbleWidth = 340;
    this._lastStreamRenderAt = 0;
    this._refs = {};

    this.root = this._build();
    this._bindEvents();
    this._bindResizeObserver();
    this._syncHeaderBar();
    this._renderHistory();
  }

  _build() {
    const modelPill = el('button', {
      type: 'button',
      className: 'ta-pill',
      title: 'Open Settings',
      onclick: () => this._onOpenSettings?.()
    });

    const teacherPill = el(
      'span',
      { className: 'ta-pill ta-pill-teacher ta-hidden' },
      createIcon('teacher', 12),
      el('span', { textContent: 'Teacher Mode' })
    );

    const clearBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-icon-btn',
        title: 'Clear conversation',
        onclick: () => this._assistant.clearHistory()
      },
      createIcon('trash', 13),
      el('span', { textContent: 'Clear' })
    );

    const chatBar = el(
      'div',
      { className: 'ta-chat-bar' },
      el('div', { className: 'ta-chat-bar-left' }, modelPill, teacherPill),
      clearBtn
    );

    const messagesContainer = el('div', { className: 'ta-chat-messages' });

    const contextCheckbox = el('input', {
      type: 'checkbox',
      checked: true,
      onchange: () => {
        this._includeProjectContext = contextCheckbox.checked;
      }
    });

    const contextLabel = el(
      'label',
      { className: 'ta-context-check' },
      contextCheckbox,
      el('span', { textContent: 'Include read-only project summary' })
    );

    const input = el('textarea', {
      className: 'ta-textarea',
      rows: '1',
      placeholder: 'Ask about Scratch blocks, debugging, or game ideas...',
      oninput: () => {
        this._autoResizeInput();
        this._updateActionButtons();
      },
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          this._submitCurrentInput();
        }
      }
    });

    const sendBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-send-btn',
        title: 'Send message',
        disabled: true,
        onclick: () => this._submitCurrentInput()
      },
      createIcon('send', 14)
    );

    const stopBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-stop-btn ta-hidden',
        title: 'Stop generating',
        onclick: () => this._assistant.abort()
      },
      createIcon('stop', 13),
      el('span', { textContent: 'Stop' })
    );

    const composer = el(
      'div',
      { className: 'ta-composer' },
      el('div', { className: 'ta-composer-top' }, contextLabel),
      el('div', { className: 'ta-composer-row' }, input, sendBtn, stopBtn)
    );

    this._refs = {
      modelPill,
      teacherPill,
      clearBtn,
      messagesContainer,
      contextCheckbox,
      input,
      sendBtn,
      stopBtn
    };

    return el('div', { className: 'ta-view' }, chatBar, messagesContainer, composer);
  }

  _bindEvents() {
    this._unsubscribers.push(
      this._events.on('chat:message', (msg) => {
        this._appendMessageNode(msg);
      }),
      this._events.on('chat:stream-status', ({ id, phase, toolName }) => {
        this._updatePlaceholderStatus(id, phase, toolName);
      }),
      this._events.on('chat:stream-delta', ({ id, content }) => {
        this._scheduleStreamRender(id, content);
      }),
      this._events.on('chat:stream-end', ({ message }) => {
        this._finalizeStreamedMessage(message);
      }),
      this._events.on('chat:message-removed', ({ id }) => {
        this._removeMessageNode(id);
      }),
      this._events.on('chat:cleared', () => {
        this._cancelStreamRaf();
        this._pendingStreamContent.clear();
        this._renderHistory();
      }),
      this._events.on('chat:loading', ({ loading }) => {
        this._updateActionButtons(loading);
        if (!loading) {
          this._refs.input.focus();
        }
      }),
      this._events.on('settings:changed', () => {
        this._syncHeaderBar();
      }),
      this._events.on('apikey:changed', () => {
        this._syncHeaderBar();
      })
    );
  }

  _syncHeaderBar() {
    const providerId = this._settings.getActiveProvider();
    const provider = this._providers.get(providerId);
    const model = this._settings.getSelectedModel(providerId);
    const hasKey = Boolean(this._settings.getApiKey(providerId));
    const pill = this._refs.modelPill;

    if (!hasKey || !model) {
      pill.className = 'ta-pill ta-pill-warn';
      pill.textContent = `${provider?.name || providerId}: Setup required`;
    } else {
      pill.className = 'ta-pill';
      pill.textContent = `${provider?.name || providerId} · ${model}`;
    }

    this._refs.teacherPill.classList.toggle('ta-hidden', !this._settings.isTeacherMode());

    const vmReady = this._projectInspector?.isAvailable();
    this._refs.contextCheckbox.disabled = !vmReady;
    if (!vmReady) {
      this._refs.contextCheckbox.title = 'Scratch VM project summary unavailable';
    }
  }

  _autoResizeInput() {
    const textarea = this._refs.input;
    textarea.style.height = 'auto';
    textarea.style.height = `${Math.min(130, Math.max(36, textarea.scrollHeight))}px`;
  }

  _updateActionButtons(loading = this._assistant.isGenerating()) {
    const hasText = Boolean(this._refs.input.value.trim());
    this._refs.sendBtn.disabled = !hasText || loading;
    this._refs.sendBtn.classList.toggle('ta-hidden', loading);
    this._refs.stopBtn.classList.toggle('ta-hidden', !loading);
  }

  async _submitCurrentInput() {
    const text = this._refs.input.value.trim();
    if (!text || this._assistant.isGenerating()) return;

    const submittedAt = nowMs();
    this._refs.input.value = '';
    this._autoResizeInput();
    this._updateActionButtons(true);

    await this._assistant.sendMessage(text, {
      includeProjectContext: this._includeProjectContext,
      submittedAt
    });
  }

  _renderEmptyState() {
    const starters = el('div', { className: 'ta-starters' });
    for (const prompt of STARTER_PROMPTS) {
      starters.appendChild(
        el('button', {
          type: 'button',
          className: 'ta-starter-btn',
          textContent: prompt,
          onclick: () => {
            this._refs.input.value = prompt;
            this._autoResizeInput();
            this._updateActionButtons();
            this._refs.input.focus();
          }
        })
      );
    }

    return el(
      'div',
      { className: 'ta-empty-state' },
      el('div', { className: 'ta-empty-title', textContent: 'Hey! Ready to build something?' }),
      el('div', {
        textContent:
          'Ask me to explain Scratch blocks, debug a script, or brainstorm project mechanics.'
      }),
      starters
    );
  }

  _createMetaNode(msg) {
    const meta = el('div', { className: 'ta-msg-meta' });
    const parts = [];

    if (msg.role === 'user') {
      const ts = formatTimestamp(msg.timestamp);
      if (ts) parts.push(ts);
    } else if (msg.role === 'assistant') {
      if (msg.meta?.providerName || msg.meta?.model) {
        parts.push(`${msg.meta.providerName || ''} ${msg.meta.model || ''}`.trim());
      }
      const ts = formatTimestamp(msg.timestamp);
      if (ts) parts.push(ts);
    }

    if (parts.length > 0) {
      meta.appendChild(el('span', { textContent: parts.join(' · ') }));
    }

    if (msg.meta?.teacherMode) {
      meta.appendChild(el('span', { className: 'ta-meta-tag', textContent: 'Teacher Mode' }));
    }
    if (Array.isArray(msg.meta?.toolRuns) && msg.meta.toolRuns.length > 0) {
      const okCount = msg.meta.toolRuns.filter((r) => r.ok).length;
      meta.appendChild(
        el('span', {
          className: 'ta-meta-tag',
          textContent: `${okCount}/${msg.meta.toolRuns.length} workspace action${msg.meta.toolRuns.length === 1 ? '' : 's'}`
        })
      );
    }
    if (msg.meta?.workspaceReport?.status) {
      const repStatus = msg.meta.workspaceReport.status;
      if (repStatus === 'verified') {
        meta.appendChild(
          el('span', { className: 'ta-meta-tag ta-meta-tag-verified', textContent: 'Verified' })
        );
      } else if (
        repStatus === 'verification_failed' ||
        repStatus === 'connection_failed' ||
        repStatus === 'unable_to_perform'
      ) {
        meta.appendChild(
          el('span', {
            className: 'ta-meta-tag ta-meta-tag-failed',
            textContent: repStatus.replace(/_/g, ' ')
          })
        );
      } else if (repStatus === 'partially_created') {
        meta.appendChild(
          el('span', { className: 'ta-meta-tag ta-meta-tag-stopped', textContent: 'Partial edit' })
        );
      }
    }
    if (msg.meta?.stopped || msg.status === 'stopped') {
      meta.appendChild(
        el('span', { className: 'ta-meta-tag ta-meta-tag-stopped', textContent: 'Stopped' })
      );
    }
    if (msg.meta?.interrupted) {
      meta.appendChild(
        el('span', { className: 'ta-meta-tag ta-meta-tag-stopped', textContent: 'Interrupted' })
      );
    }

    return meta.childNodes.length > 0 ? meta : null;
  }

  _createStreamingPlaceholder(label = 'Connecting...') {
    return el(
      'div',
      { className: 'ta-stream-placeholder' },
      el(
        'div',
        { className: 'ta-dots' },
        el('span', { className: 'ta-dot' }),
        el('span', { className: 'ta-dot' }),
        el('span', { className: 'ta-dot' })
      ),
      el('span', { className: 'ta-stream-label', textContent: label })
    );
  }

  _createMessageElement(msg) {
    if (msg.role === 'user') {
      const metaNode = this._createMetaNode(msg);
      const node = el(
        'div',
        { className: 'ta-msg ta-msg-user' },
        el('div', { className: 'ta-bubble', textContent: msg.content }),
        metaNode
      );
      this._messageNodes.set(msg.id, { root: node, bubble: null, metaSlot: null });
      return node;
    }

    if (msg.role === 'error') {
      const needsSettings =
        msg.meta?.code === 'missing_api_key' ||
        msg.meta?.code === 'missing_model' ||
        msg.meta?.code === 'auth_error';

      const node = el(
        'div',
        { className: 'ta-msg ta-msg-error' },
        el(
          'div',
          { className: 'ta-bubble' },
          el('div', { textContent: msg.content }),
          needsSettings
            ? el(
                'button',
                {
                  type: 'button',
                  className: 'ta-icon-btn',
                  style: 'margin-top:8px;',
                  onclick: () => this._onOpenSettings?.()
                },
                createIcon('settings', 13),
                el('span', { textContent: 'Open Settings' })
              )
            : null
        )
      );
      this._messageNodes.set(msg.id, { root: node, bubble: null, metaSlot: null });
      return node;
    }

    const bubble = el('div', { className: 'ta-bubble' });
    const entry = {
      root: null,
      bubble,
      metaSlot: null,
      mdContainer: null,
      renderedBlocks: [],
      caretEl: null
    };

    if (msg.status === 'streaming' && !msg.content) {
      bubble.appendChild(this._createStreamingPlaceholder('Connecting...'));
    } else {
      this._reconcileBubble(entry, msg.content, { isStreaming: msg.status === 'streaming' });
    }

    const metaSlot = el('div');
    const metaNode = msg.status === 'streaming' ? null : this._createMetaNode(msg);
    if (metaNode) {
      metaSlot.appendChild(metaNode);
    }

    const node = el('div', { className: 'ta-msg ta-msg-assistant' }, bubble, metaSlot);
    entry.root = node;
    entry.metaSlot = metaSlot;
    this._messageNodes.set(msg.id, entry);
    return node;
  }

  _getAvailableBubbleWidth() {
    const cw = this._refs?.messagesContainer?.clientWidth;
    if (Number.isFinite(cw) && cw > 80) {
      this._lastBubbleWidth = Math.max(180, cw - 52);
    }
    return this._lastBubbleWidth;
  }

  _destroyEntryBlocks(entry) {
    if (!entry?.renderedBlocks) return;
    for (const rb of entry.renderedBlocks) {
      rb?.controller?.destroy?.();
    }
    entry.renderedBlocks = [];
    entry.mdContainer = null;
    entry.caretEl = null;
  }

  _reconcileBubble(entry, content, { isStreaming = false } = {}) {
    if (!entry?.bubble) return;
    const blocks = parseMarkdownBlocks(content);
    const containerWidth = this._getAvailableBubbleWidth();

    if (blocks.length === 0) {
      this._destroyEntryBlocks(entry);
      const p = el('p', { className: 'ta-md-p', textContent: content || '' });
      if (isStreaming) {
        entry.caretEl = el('span', { className: 'ta-stream-caret' });
        entry.bubble.replaceChildren(p, entry.caretEl);
      } else {
        entry.bubble.replaceChildren(p);
      }
      return;
    }

    if (!entry.mdContainer) {
      entry.mdContainer = el('div', { className: 'ta-markdown' });
      entry.renderedBlocks = [];
      entry.bubble.replaceChildren(entry.mdContainer);
    }

    const prev = entry.renderedBlocks;
    const next = [];

    for (let i = 0; i < blocks.length; i += 1) {
      const block = blocks[i];
      const key = computeBlockRenderKey(block, isStreaming);
      const existing = prev[i];

      if (existing && existing.key === key) {
        next.push(existing);
        continue;
      }

      const rendered = renderMarkdownBlock(block, {
        scratchblocksRenderer: this._scratchblocksRenderer,
        isStreaming,
        containerWidth,
        shadowRoot: this._shadowRoot
      });

      if (existing) {
        existing.controller?.destroy?.();
        entry.mdContainer.replaceChild(rendered.element, existing.element);
      } else {
        entry.mdContainer.appendChild(rendered.element);
      }

      next.push({
        key,
        element: rendered.element,
        controller: rendered.blockController
      });
    }

    for (let i = blocks.length; i < prev.length; i += 1) {
      prev[i]?.controller?.destroy?.();
      prev[i]?.element?.remove?.();
    }
    entry.renderedBlocks = next;

    if (isStreaming) {
      if (!entry.caretEl) {
        entry.caretEl = el('span', { className: 'ta-stream-caret' });
      }
      if (entry.caretEl.parentNode !== entry.bubble) {
        entry.bubble.appendChild(entry.caretEl);
      }
    } else if (entry.caretEl) {
      entry.caretEl.remove();
      entry.caretEl = null;
    }
  }

  _bindResizeObserver() {
    const container = this._refs?.messagesContainer;
    if (!container || typeof globalThis.ResizeObserver !== 'function') return;

    const raf =
      typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame.bind(globalThis)
        : (fn) => setTimeout(fn, 16);

    this._resizeObserver = new globalThis.ResizeObserver(() => {
      if (this._resizeRafId !== null) return;
      this._resizeRafId = raf(() => {
        this._resizeRafId = null;
        this.handleContainerResize();
      });
    });
    this._resizeObserver.observe(container);
  }

  handleContainerResize(explicitWidth = null) {
    const width =
      Number.isFinite(Number(explicitWidth)) && Number(explicitWidth) > 0
        ? Math.max(180, Number(explicitWidth))
        : this._getAvailableBubbleWidth();
    this._lastBubbleWidth = width;
    for (const entry of this._messageNodes.values()) {
      for (const rb of entry.renderedBlocks || []) {
        rb?.controller?.updateWidth?.(width);
      }
    }
  }

  _updatePlaceholderStatus(id, phase, toolName = '') {
    const entry = this._messageNodes.get(id);
    if (!entry?.bubble) return;
    const label = entry.bubble.querySelector('.ta-stream-label');
    if (label) {
      if (phase === 'tools') {
        label.textContent = toolName ? `Running ${toolName}...` : 'Working on workspace...';
      } else if (phase === 'thinking') {
        label.textContent = 'Thinking...';
      } else {
        label.textContent = 'Connecting...';
      }
    }
  }

  _scheduleStreamRender(id, content) {
    this._pendingStreamContent.set(id, content);
    if (this._streamRafId !== null) return;

    const raf =
      typeof globalThis.requestAnimationFrame === 'function'
        ? globalThis.requestAnimationFrame.bind(globalThis)
        : (fn) => setTimeout(fn, 16);

    const tick = () => {
      this._streamRafId = null;
      const now = nowMs();
      if (now - this._lastStreamRenderAt < STREAM_RENDER_INTERVAL_MS && this._pendingStreamContent.size > 0) {
        this._streamRafId = raf(tick);
        return;
      }
      this._flushPendingStreamRenders();
    };

    this._streamRafId = raf(tick);
  }

  _flushPendingStreamRenders() {
    if (this._pendingStreamContent.size === 0) return;
    const wasNearBottom = this._isNearBottom();
    this._lastStreamRenderAt = nowMs();

    for (const [id, content] of this._pendingStreamContent.entries()) {
      const entry = this._messageNodes.get(id);
      if (!entry?.bubble) continue;
      this._reconcileBubble(entry, content, { isStreaming: true });
    }
    this._pendingStreamContent.clear();

    if (wasNearBottom) {
      this._scrollToBottom();
    }
  }

  _cancelStreamRaf() {
    if (this._streamRafId !== null) {
      if (typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(this._streamRafId);
      } else {
        clearTimeout(this._streamRafId);
      }
      this._streamRafId = null;
    }
  }

  _finalizeStreamedMessage(message) {
    if (!message) return;
    this._cancelStreamRaf();
    this._pendingStreamContent.delete(message.id);

    const wasNearBottom = this._isNearBottom();
    const entry = this._messageNodes.get(message.id);

    if (entry?.bubble) {
      this._reconcileBubble(entry, message.content, { isStreaming: false });
      if (entry.metaSlot) {
        entry.metaSlot.replaceChildren();
        const metaNode = this._createMetaNode(message);
        if (metaNode) {
          entry.metaSlot.appendChild(metaNode);
        }
      }
    }

    this._assistant.recordRenderComplete(message.id);

    if (wasNearBottom) {
      this._scrollToBottom();
    }
  }

  _removeMessageNode(id) {
    this._pendingStreamContent.delete(id);
    const entry = this._messageNodes.get(id);
    this._destroyEntryBlocks(entry);
    if (entry?.root) {
      entry.root.remove();
    }
    this._messageNodes.delete(id);

    if (this._assistant.getHistory().length === 0) {
      this._renderHistory();
    }
  }

  _renderHistory() {
    for (const entry of this._messageNodes.values()) {
      this._destroyEntryBlocks(entry);
    }
    const container = this._refs.messagesContainer;
    container.replaceChildren();
    this._messageNodes.clear();

    const history = this._assistant.getHistory();
    if (history.length === 0) {
      container.appendChild(this._renderEmptyState());
      return;
    }

    for (const msg of history) {
      container.appendChild(this._createMessageElement(msg));
    }
    this._scrollToBottom();
  }

  _appendMessageNode(msg) {
    const container = this._refs.messagesContainer;
    const empty = container.querySelector('.ta-empty-state');
    if (empty) {
      empty.remove();
    }
    const wasNearBottom = this._isNearBottom();
    container.appendChild(this._createMessageElement(msg));

    if (msg.role === 'assistant' && msg.status === 'complete') {
      this._assistant.recordRenderComplete(msg.id);
    }

    if (msg.role === 'user' || wasNearBottom) {
      this._scrollToBottom();
    }
  }

  _isNearBottom() {
    const container = this._refs.messagesContainer;
    return container.scrollHeight - container.scrollTop - container.clientHeight < 72;
  }

  _scrollToBottom() {
    const container = this._refs.messagesContainer;
    container.scrollTop = container.scrollHeight;
  }

  focusInput() {
    this._refs.input.focus();
  }

  destroy() {
    this._cancelStreamRaf();
    if (this._resizeRafId !== null) {
      if (typeof globalThis.cancelAnimationFrame === 'function') {
        globalThis.cancelAnimationFrame(this._resizeRafId);
      } else {
        clearTimeout(this._resizeRafId);
      }
      this._resizeRafId = null;
    }
    this._resizeObserver?.disconnect?.();
    this._resizeObserver = null;
    for (const entry of this._messageNodes.values()) {
      this._destroyEntryBlocks(entry);
    }
    this._pendingStreamContent.clear();
    this._messageNodes.clear();
    for (const unsub of this._unsubscribers) {
      unsub();
    }
    this._unsubscribers = [];
  }
}
