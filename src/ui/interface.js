import { ChatView } from './chat.js';
import { UI_STYLES, createIcon, el } from './components.js';
import { SettingsView } from './settings.js';

const HOST_ELEMENT_ID = 'turboai-extension-host';

/**
 * Top-level Shadow DOM UI shell for TurboAI.
 * Isolates all injected styles and DOM elements from TurboWarp's editor UI.
 */
export class TurboAIInterface {
  constructor({ assistant, settings, providers, projectInspector, events }) {
    this._assistant = assistant;
    this._settings = settings;
    this._providers = providers;
    this._projectInspector = projectInspector;
    this._events = events;

    this._mounted = false;
    this._open = false;
    this._activeTab = 'chat';

    this._host = null;
    this._shadow = null;
    this._launcher = null;
    this._launcherTeacherBadge = null;
    this._panel = null;
    this._body = null;
    this._chatTabBtn = null;
    this._settingsTabBtn = null;

    this._chatView = null;
    this._settingsView = null;
    this._unsubscribers = [];
  }

  isMounted() {
    return this._mounted;
  }

  isOpen() {
    return this._open;
  }

  mount() {
    if (this._mounted) return true;
    if (typeof globalThis.document === 'undefined') {
      return false;
    }

    if (!document.body) {
      document.addEventListener('DOMContentLoaded', () => this.mount(), { once: true });
      return false;
    }

    const existing = document.getElementById(HOST_ELEMENT_ID);
    if (existing) {
      existing.remove();
    }

    this._host = document.createElement('div');
    this._host.id = HOST_ELEMENT_ID;
    this._shadow = this._host.attachShadow({ mode: 'open' });

    const styleEl = document.createElement('style');
    styleEl.textContent = UI_STYLES;
    this._shadow.appendChild(styleEl);

    this._launcherTeacherBadge = el('span', {
      className: 'ta-launcher-badge ta-hidden',
      textContent: 'Teacher'
    });

    this._launcher = el(
      'button',
      {
        type: 'button',
        className: 'ta-launcher',
        title: 'Open TurboAI Assistant',
        onclick: () => this.toggle()
      },
      createIcon('sparkle', 16),
      el('span', { textContent: 'TurboAI' }),
      this._launcherTeacherBadge
    );

    this._chatTabBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-tab ta-active',
        onclick: () => this.setTab('chat')
      },
      createIcon('chat', 13),
      el('span', { textContent: 'Chat' })
    );

    this._settingsTabBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-tab',
        onclick: () => this.setTab('settings')
      },
      createIcon('settings', 13),
      el('span', { textContent: 'Settings' })
    );

    const closeBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-icon-btn',
        title: 'Close TurboAI',
        onclick: () => this.close()
      },
      createIcon('close', 15)
    );

    const header = el(
      'div',
      { className: 'ta-header' },
      el(
        'div',
        { className: 'ta-brand' },
        el('span', { className: 'ta-brand-icon' }, createIcon('sparkle', 15)),
        el('span', { textContent: 'TurboAI' })
      ),
      el(
        'div',
        { className: 'ta-header-actions' },
        el('div', { className: 'ta-tabs' }, this._chatTabBtn, this._settingsTabBtn),
        closeBtn
      )
    );

    this._chatView = new ChatView({
      assistant: this._assistant,
      settings: this._settings,
      providers: this._providers,
      projectInspector: this._projectInspector,
      events: this._events,
      onOpenSettings: () => this.setTab('settings')
    });

    this._settingsView = new SettingsView({
      settings: this._settings,
      providers: this._providers,
      assistant: this._assistant,
      events: this._events
    });

    this._body = el('div', { className: 'ta-body' }, this._chatView.root, this._settingsView.root);

    this._panel = el('aside', { className: 'ta-panel ta-hidden' }, header, this._body);

    this._shadow.appendChild(this._launcher);
    this._shadow.appendChild(this._panel);
    document.body.appendChild(this._host);

    this._unsubscribers.push(
      this._events.on('misc:changed', () => this._syncLauncherBadge()),
      this._events.on('settings:changed', () => this._syncLauncherBadge())
    );

    this._mounted = true;
    this._syncLauncherBadge();
    this.setTab(this._activeTab);
    return true;
  }

  _syncLauncherBadge() {
    if (!this._launcherTeacherBadge) return;
    this._launcherTeacherBadge.classList.toggle('ta-hidden', !this._settings.isTeacherMode());
  }

  open(tab = this._activeTab) {
    if (!this._mounted && !this.mount()) {
      return;
    }
    this._open = true;
    this._panel.classList.remove('ta-hidden');
    this.setTab(tab);
  }

  close() {
    this._open = false;
    if (this._panel) {
      this._panel.classList.add('ta-hidden');
    }
  }

  toggle() {
    if (this._open) {
      this.close();
    } else {
      this.open(this._activeTab);
    }
  }

  setTab(tab) {
    this._activeTab = tab === 'settings' ? 'settings' : 'chat';
    if (!this._mounted) return;

    const isChat = this._activeTab === 'chat';
    this._chatTabBtn.classList.toggle('ta-active', isChat);
    this._settingsTabBtn.classList.toggle('ta-active', !isChat);
    this._chatView.root.classList.toggle('ta-hidden', !isChat);
    this._settingsView.root.classList.toggle('ta-hidden', isChat);

    if (isChat && this._open) {
      this._chatView.focusInput();
    } else if (!isChat) {
      this._settingsView.syncFromState();
    }
  }

  unmount() {
    for (const unsub of this._unsubscribers) {
      unsub();
    }
    this._unsubscribers = [];
    this._chatView?.destroy();
    this._settingsView?.destroy();
    this._host?.remove();
    this._host = null;
    this._shadow = null;
    this._mounted = false;
    this._open = false;
  }
}
