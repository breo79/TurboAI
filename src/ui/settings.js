import {
  MAX_TOKENS_MAX,
  MAX_TOKENS_MIN,
  TEMPERATURE_MAX,
  TEMPERATURE_MIN
} from '../core/settings.js';
import { createIcon, createToggle, el } from './components.js';

/**
 * Organized settings interface for General (provider, model, keys, parameters)
 * and Miscellaneous (Teacher Mode, Allow Swearing) options.
 */
export class SettingsView {
  constructor({ settings, providers, assistant, events }) {
    this._settings = settings;
    this._providers = providers;
    this._assistant = assistant;
    this._events = events;

    this._showKey = false;
    this._discovering = false;
    this._modelStatusText = '';
    this._modelStatusError = false;
    this._unsubscribers = [];
    this._refs = {};

    this.root = this._build();
    this._bindEvents();
    this.syncFromState();
  }

  _build() {
    // --- General Settings ---
    const providerSelect = el('select', {
      id: 'ta-provider-select',
      className: 'ta-select',
      onchange: () => {
        this._showKey = false;
        this._modelStatusText = '';
        this._modelStatusError = false;
        this._settings.setActiveProvider(providerSelect.value);
        this.syncFromState();
      }
    });

    for (const provider of this._providers.list()) {
      providerSelect.appendChild(
        el('option', { value: provider.id, textContent: provider.name })
      );
    }

    const apiKeyInput = el('input', {
      id: 'ta-apikey-input',
      type: 'password',
      className: 'ta-input',
      autocomplete: 'off',
      spellcheck: 'false',
      oninput: () => {
        this._settings.setApiKey(apiKeyInput.value);
        this._updateKeyNotice();
      }
    });

    const toggleKeyBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-icon-btn',
        title: 'Show or hide API key',
        onclick: () => {
          this._showKey = !this._showKey;
          this._updateKeyVisibility();
        }
      },
      createIcon('eye', 15)
    );

    const clearKeyBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-icon-btn',
        title: 'Clear API key for this provider',
        onclick: () => {
          this._settings.clearApiKey();
          this._showKey = false;
          this.syncFromState();
        }
      },
      createIcon('trash', 15)
    );

    const rememberToggle = createToggle({
      id: 'ta-remember-key',
      label: 'Remember API key',
      description: 'Save this provider key in browser localStorage (unencrypted).',
      checked: false,
      onChange: (checked) => {
        this._settings.setRememberApiKey(checked);
        this._updateKeyNotice();
      }
    });

    const keyNotice = el('div', { className: 'ta-notice' });

    const modelSelect = el('select', {
      id: 'ta-model-select',
      className: 'ta-select',
      onchange: () => {
        this._settings.setSelectedModel(modelSelect.value);
        this._updateParameterCapabilities();
      }
    });

    const refreshModelsBtn = el(
      'button',
      {
        type: 'button',
        className: 'ta-icon-btn',
        title: 'Refresh model list from provider',
        onclick: () => this._handleRefreshModels()
      },
      createIcon('refresh', 14),
      el('span', { textContent: 'Refresh' })
    );

    const modelStatus = el('div', { className: 'ta-hint' });

    const tempValueLabel = el('span', { className: 'ta-hint', textContent: '0.7' });
    const tempInput = el('input', {
      id: 'ta-temp-range',
      type: 'range',
      className: 'ta-range',
      min: String(TEMPERATURE_MIN),
      max: String(TEMPERATURE_MAX),
      step: '0.1',
      oninput: () => {
        const val = Number(tempInput.value);
        tempValueLabel.textContent = val.toFixed(1);
        this._settings.setTemperature(val);
      }
    });
    const tempHint = el('div', { className: 'ta-hint' });

    const maxTokensInput = el('input', {
      id: 'ta-max-tokens',
      type: 'number',
      className: 'ta-input',
      min: String(MAX_TOKENS_MIN),
      max: String(MAX_TOKENS_MAX),
      step: '64',
      onchange: () => {
        const raw = maxTokensInput.value.trim();
        this._settings.setMaxTokens(raw === '' ? null : Number(raw));
        maxTokensInput.value =
          this._settings.getMaxTokens() === null ? '' : String(this._settings.getMaxTokens());
      }
    });
    const maxTokensHint = el('div', { className: 'ta-hint' });

    const autosaveStatus = el('span', {
      className: 'ta-autosave',
      textContent: 'Auto-saved'
    });

    const generalSection = el(
      'section',
      { className: 'ta-section' },
      el(
        'div',
        { className: 'ta-section-header' },
        el('h3', { className: 'ta-section-title', textContent: 'General' }),
        autosaveStatus
      ),
      el(
        'div',
        { className: 'ta-field' },
        el('label', { className: 'ta-label', for: 'ta-provider-select', textContent: 'AI Provider' }),
        providerSelect
      ),
      el(
        'div',
        { className: 'ta-field' },
        el(
          'div',
          { className: 'ta-field-row' },
          el('label', { className: 'ta-label', for: 'ta-apikey-input', textContent: 'API Key' }),
          el('span', { className: 'ta-hint', textContent: 'Isolated per provider' })
        ),
        el('div', { className: 'ta-input-group' }, apiKeyInput, toggleKeyBtn, clearKeyBtn),
        rememberToggle.element,
        keyNotice
      ),
      el(
        'div',
        { className: 'ta-field' },
        el(
          'div',
          { className: 'ta-field-row' },
          el('label', { className: 'ta-label', for: 'ta-model-select', textContent: 'Model' }),
          refreshModelsBtn
        ),
        modelSelect,
        modelStatus
      ),
      el(
        'div',
        { className: 'ta-field' },
        el(
          'div',
          { className: 'ta-field-row' },
          el('label', { className: 'ta-label', for: 'ta-temp-range', textContent: 'Temperature' }),
          tempValueLabel
        ),
        tempInput,
        tempHint
      ),
      el(
        'div',
        { className: 'ta-field' },
        el('label', {
          className: 'ta-label',
          for: 'ta-max-tokens',
          textContent: 'Max Output Tokens'
        }),
        maxTokensInput,
        maxTokensHint
      )
    );

    // --- Miscellaneous Settings ---
    const teacherToggle = createToggle({
      id: 'ta-teacher-mode',
      label: 'Teacher Mode',
      description: 'Explains how to make changes instead of performing them.',
      checked: this._settings.isTeacherMode(),
      onChange: (checked) => {
        this._settings.setTeacherMode(checked);
      }
    });

    const swearingToggle = createToggle({
      id: 'ta-allow-swearing',
      label: 'Allow Swearing',
      description: 'Allows natural profanity in TurboAI\'s responses when appropriate.',
      checked: this._settings.isSwearingAllowed(),
      onChange: (checked) => {
        this._settings.setAllowSwearing(checked);
      }
    });

    const miscSection = el(
      'section',
      { className: 'ta-section' },
      el(
        'div',
        { className: 'ta-section-header' },
        el('h3', { className: 'ta-section-title', textContent: 'Miscellaneous' })
      ),
      teacherToggle.element,
      swearingToggle.element
    );

    this._refs = {
      providerSelect,
      apiKeyInput,
      toggleKeyBtn,
      clearKeyBtn,
      rememberToggle,
      keyNotice,
      modelSelect,
      refreshModelsBtn,
      modelStatus,
      tempInput,
      tempValueLabel,
      tempHint,
      maxTokensInput,
      maxTokensHint,
      teacherToggle,
      swearingToggle,
      autosaveStatus
    };

    return el('div', { className: 'ta-view' }, el('div', { className: 'ta-settings-scroll' }, generalSection, miscSection));
  }

  _bindEvents() {
    this._unsubscribers.push(
      this._events.on('settings:changed', () => {
        this._flashAutosave();
        this.syncFromState();
      }),
      this._events.on('models:updated', ({ providerId }) => {
        if (providerId === this._settings.getActiveProvider()) {
          this._renderModelOptions();
        }
      }),
      this._events.on('misc:changed', () => {
        this._refs.teacherToggle.setChecked(this._settings.isTeacherMode());
        this._refs.swearingToggle.setChecked(this._settings.isSwearingAllowed());
      })
    );
  }

  _flashAutosave() {
    const elStatus = this._refs.autosaveStatus;
    if (!elStatus) return;
    elStatus.textContent = 'Saved';
    clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      elStatus.textContent = 'Auto-saved';
    }, 1200);
  }

  async _handleRefreshModels() {
    if (this._discovering) return;
    const providerId = this._settings.getActiveProvider();
    const provider = this._providers.get(providerId);

    this._discovering = true;
    this._modelStatusError = false;
    this._modelStatusText = `Fetching live model catalog from ${provider?.name || providerId}...`;
    this._renderModelStatus();
    this._refs.refreshModelsBtn.disabled = true;

    try {
      const models = await this._assistant.discoverModels(providerId);
      this._modelStatusError = false;
      this._modelStatusText =
        models.length > 0
          ? `Loaded ${models.length} models from ${provider?.name || providerId}.`
          : `No compatible chat models were returned by ${provider?.name || providerId}.`;
    } catch (err) {
      this._modelStatusError = true;
      this._modelStatusText = err?.message || 'Could not load models.';
    } finally {
      this._discovering = false;
      this._refs.refreshModelsBtn.disabled = false;
      this._renderModelOptions();
      this._renderModelStatus();
      this._updateParameterCapabilities();
    }
  }

  _updateKeyVisibility() {
    this._refs.apiKeyInput.type = this._showKey ? 'text' : 'password';
    this._refs.toggleKeyBtn.replaceChildren(
      createIcon(this._showKey ? 'eyeOff' : 'eye', 15)
    );
  }

  _updateKeyNotice() {
    const providerId = this._settings.getActiveProvider();
    const provider = this._providers.get(providerId);
    const mode = this._settings.getApiKeyMode(providerId);
    const remember = this._settings.isApiKeyRemembered(providerId);
    const notice = this._refs.keyNotice;

    if (remember) {
      notice.className = 'ta-notice ta-notice-warn';
      notice.replaceChildren(
        createIcon('warning', 15),
        el('span', {
          textContent: `Stored in localStorage (unencrypted). Browser storage is not encrypted — avoid remembering keys on shared devices.`
        })
      );
      return;
    }

    if (mode === 'session') {
      notice.className = 'ta-notice ta-notice-info';
      notice.textContent =
        'Session-only key: kept in memory for this tab only and cleared on reload.';
      return;
    }

    notice.className = 'ta-notice';
    notice.textContent = `No API key set for ${provider?.name || providerId}. Enter a key above (session-only unless Remember is enabled).`;
  }

  _renderModelOptions() {
    const providerId = this._settings.getActiveProvider();
    const selectedModel = this._settings.getSelectedModel(providerId);
    const models = this._providers.getCachedModels(providerId);
    const select = this._refs.modelSelect;

    select.replaceChildren();

    if (models.length === 0) {
      if (selectedModel) {
        select.appendChild(
          el('option', { value: selectedModel, textContent: `${selectedModel} (saved)` })
        );
      } else {
        select.appendChild(
          el('option', { value: '', textContent: 'Click Refresh to load models from provider' })
        );
      }
      select.value = selectedModel || '';
      return;
    }

    const recommended = models.filter((m) => m.recommended);
    const others = models.filter((m) => !m.recommended);

    if (recommended.length > 0) {
      const group = el('optgroup', { label: 'Recommended (Stable)' });
      for (const m of recommended) {
        group.appendChild(el('option', { value: m.id, textContent: m.name }));
      }
      select.appendChild(group);
    }

    if (others.length > 0) {
      const group = el('optgroup', { label: 'All Available Models' });
      for (const m of others) {
        const label = m.stability === 'preview' ? `${m.name} [preview]` : m.name;
        group.appendChild(el('option', { value: m.id, textContent: label }));
      }
      select.appendChild(group);
    }

    if (selectedModel && !models.some((m) => m.id === selectedModel)) {
      select.appendChild(
        el('option', { value: selectedModel, textContent: `${selectedModel} (saved)` })
      );
    }

    select.value = selectedModel || '';
  }

  _renderModelStatus() {
    const status = this._refs.modelStatus;
    status.textContent = this._modelStatusText || '';
    status.style.color = this._modelStatusError ? '#ff8a8a' : '';
  }

  _updateParameterCapabilities() {
    const providerId = this._settings.getActiveProvider();
    const modelId = this._settings.getSelectedModel(providerId);
    const modelInfo = this._providers.getModelInfo(providerId, modelId);

    const supportsTemp = modelInfo ? modelInfo.supportsTemperature : true;
    this._refs.tempInput.disabled = !supportsTemp;
    this._refs.tempHint.textContent = supportsTemp
      ? 'Controls randomness (0.0 = focused, 2.0 = creative).'
      : 'Disabled: the selected model does not support temperature.';

    const supportsMax = modelInfo ? modelInfo.supportsMaxTokens : true;
    this._refs.maxTokensInput.disabled = !supportsMax;
    this._refs.maxTokensHint.textContent = supportsMax
      ? `Upper bound on reply length (${MAX_TOKENS_MIN}–${MAX_TOKENS_MAX}).`
      : 'Disabled: the selected model does not support max output tokens.';
  }

  syncFromState() {
    const providerId = this._settings.getActiveProvider();
    const provider = this._providers.get(providerId);

    this._refs.providerSelect.value = providerId;
    this._refs.apiKeyInput.value = this._settings.getApiKey(providerId);
    this._refs.apiKeyInput.placeholder = provider?.apiKeyPlaceholder || 'Enter API key...';
    this._refs.rememberToggle.setChecked(this._settings.isApiKeyRemembered(providerId));
    this._updateKeyVisibility();
    this._updateKeyNotice();

    this._renderModelOptions();
    this._renderModelStatus();

    const temp = this._settings.getTemperature();
    const displayTemp = temp === null ? 0.7 : temp;
    this._refs.tempInput.value = String(displayTemp);
    this._refs.tempValueLabel.textContent = temp === null ? 'Default' : displayTemp.toFixed(1);

    const maxTokens = this._settings.getMaxTokens();
    this._refs.maxTokensInput.value = maxTokens === null ? '' : String(maxTokens);
    this._updateParameterCapabilities();

    this._refs.teacherToggle.setChecked(this._settings.isTeacherMode());
    this._refs.swearingToggle.setChecked(this._settings.isSwearingAllowed());
  }

  destroy() {
    clearTimeout(this._saveTimer);
    for (const unsub of this._unsubscribers) {
      unsub();
    }
    this._unsubscribers = [];
  }
}
