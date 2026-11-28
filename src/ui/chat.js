import { createIcon, el, renderMarkdown } from './components.js';

const STARTER_PROMPTS = [
  'How do I make smooth platformer movement with gravity and wall collisions?',
  'Explain how Scratch clones work and common bugs to avoid.',
  'Help me brainstorm a fun boss fight mechanic for a Scratch game.'
];

/**
 * Lightweight conversational interface supporting markdown code blocks,
 * copyable snippets, loading/stop controls, and Teacher Mode visibility.
 */
export class ChatView {
  constructor({ assistant, settings, providers, projectInspector, events, onOpenSettings }) {
    this._assistant = assistant;
    this._settings = settings;
    this._providers = providers;
    this._projectInspector = projectInspector;
    this._events = events;
    this._onOpenSettings = onOpenSettings;

    this._includeProjectContext = true;
    this._unsubscribers = [];
    this._refs = {};

    this.root = this._build();
    this._bindEvents();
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
      createIcon('trash', 14),
      el('span', { textContent: 'Clear' })
    );

    const chatBar = el(
      'div',
      { className: 'ta-chat-bar' },
      el('div', { className: 'ta-chat-bar-left' }, modelPill, teacherPill),
      clearBtn
    );

    const messagesContainer = el('div', { className: 'ta-chat-messages' });

    const loadingRow = el(
      'div',
      { className: 'ta-loading-row ta-hidden' },
      el(
        'div',
        { style: 'display:flex;align-items:center;gap:8px;' },
        el(
          'div',
          { className: 'ta-dots' },
          el('span', { className: 'ta-dot' }),
          el('span', { className: 'ta-dot' }),
          el('span', { className: 'ta-dot' })
        ),
        el('span', { textContent: 'TurboAI is thinking...' })
      ),
      el(
        'button',
        {
          type: 'button',
          className: 'ta-icon-btn',
          onclick: () => this._assistant.abort()
        },
        createIcon('stop', 13),
        el('span', { textContent: 'Stop' })
      )
    );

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
        this._updateSendButton();
      },
      onkeydown: (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          this._submitCurrentInput();
        }
      }
    });

    const sendBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-send-btn',
        disabled: true,
        onclick: () => this._submitCurrentInput()
      },
      createIcon('send', 15)
    );

    const composer = el(
      'div',
      { className: 'ta-composer' },
      el('div', { className: 'ta-composer-top' }, contextLabel),
      el('div', { className: 'ta-composer-row' }, input, sendBtn)
    );

    this._refs = {
      modelPill,
      teacherPill,
      clearBtn,
      messagesContainer,
      loadingRow,
      contextCheckbox,
      input,
      sendBtn
    };

    return el('div', { className: 'ta-view' }, chatBar, messagesContainer, loadingRow, composer);
  }

  _bindEvents() {
    this._unsubscribers.push(
      this._events.on('chat:message', (msg) => {
        this._appendMessageNode(msg);
      }),
      this._events.on('chat:cleared', () => {
        this._renderHistory();
      }),
      this._events.on('chat:loading', ({ loading }) => {
        this._refs.loadingRow.classList.toggle('ta-hidden', !loading);
        this._updateSendButton();
        this._scrollToBottom();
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
    textarea.style.height = `${Math.min(130, Math.max(38, textarea.scrollHeight))}px`;
  }

  _updateSendButton() {
    const hasText = Boolean(this._refs.input.value.trim());
    this._refs.sendBtn.disabled = !hasText || this._assistant.isGenerating();
  }

  async _submitCurrentInput() {
    const text = this._refs.input.value.trim();
    if (!text || this._assistant.isGenerating()) return;

    this._refs.input.value = '';
    this._autoResizeInput();
    this._updateSendButton();

    await this._assistant.sendMessage(text, {
      includeProjectContext: this._includeProjectContext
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
            this._updateSendButton();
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

  _createMessageElement(msg) {
    if (msg.role === 'user') {
      return el(
        'div',
        { className: 'ta-msg ta-msg-user' },
        el('div', { className: 'ta-bubble', textContent: msg.content })
      );
    }

    if (msg.role === 'error') {
      const needsSettings =
        msg.meta?.code === 'missing_api_key' ||
        msg.meta?.code === 'missing_model' ||
        msg.meta?.code === 'auth_error';

      return el(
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
    }

    const metaParts = [];
    if (msg.meta?.providerName || msg.meta?.model) {
      metaParts.push(`${msg.meta.providerName || ''} ${msg.meta.model || ''}`.trim());
    }
    if (msg.meta?.teacherMode) {
      metaParts.push('Teacher Mode');
    }

    return el(
      'div',
      { className: 'ta-msg ta-msg-assistant' },
      el('div', { className: 'ta-bubble' }, renderMarkdown(msg.content)),
      metaParts.length > 0
        ? el('div', { className: 'ta-msg-meta', textContent: metaParts.join(' · ') })
        : null
    );
  }

  _renderHistory() {
    const container = this._refs.messagesContainer;
    container.replaceChildren();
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
    container.appendChild(this._createMessageElement(msg));
    this._scrollToBottom();
  }

  _scrollToBottom() {
    const container = this._refs.messagesContainer;
    container.scrollTop = container.scrollHeight;
  }

  focusInput() {
    this._refs.input.focus();
  }

  destroy() {
    for (const unsub of this._unsubscribers) {
      unsub();
    }
    this._unsubscribers = [];
  }
}
