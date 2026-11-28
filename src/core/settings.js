import { clamp } from './utils.js';
import {
  SETTINGS_KEY,
  REMEMBERED_KEYS_KEY,
  STORAGE_SECURITY_NOTICE,
  StorageService
} from './storage.js';
import { EventBus } from './events.js';

export const PROVIDER_IDS = ['openai', 'openrouter', 'gemini'];

export const TEMPERATURE_MIN = 0.0;
export const TEMPERATURE_MAX = 2.0;
export const MAX_TOKENS_MIN = 64;
export const MAX_TOKENS_MAX = 32768;

export const DEFAULT_SETTINGS = Object.freeze({
  provider: 'openai',
  providers: {
    openai: { model: '', rememberApiKey: false },
    openrouter: { model: '', rememberApiKey: false },
    gemini: { model: '', rememberApiKey: false }
  },
  temperature: 0.7,
  maxTokens: 2048,
  misc: {
    teacherMode: false,
    allowSwearing: true
  }
});

function createDefaultSettingsCopy() {
  return {
    provider: DEFAULT_SETTINGS.provider,
    providers: {
      openai: { ...DEFAULT_SETTINGS.providers.openai },
      openrouter: { ...DEFAULT_SETTINGS.providers.openrouter },
      gemini: { ...DEFAULT_SETTINGS.providers.gemini }
    },
    temperature: DEFAULT_SETTINGS.temperature,
    maxTokens: DEFAULT_SETTINGS.maxTokens,
    misc: { ...DEFAULT_SETTINGS.misc }
  };
}

/**
 * Validate and sanitize persisted settings.
 * Strips any accidental API key fields from the general settings object.
 */
export function sanitizeSettings(raw) {
  const clean = createDefaultSettingsCopy();
  if (!raw || typeof raw !== 'object') return clean;

  if (typeof raw.provider === 'string' && PROVIDER_IDS.includes(raw.provider)) {
    clean.provider = raw.provider;
  }

  if (raw.providers && typeof raw.providers === 'object') {
    for (const id of PROVIDER_IDS) {
      const entry = raw.providers[id];
      if (!entry || typeof entry !== 'object') continue;
      clean.providers[id] = {
        model: typeof entry.model === 'string' ? entry.model.trim() : '',
        rememberApiKey: Boolean(entry.rememberApiKey)
      };
    }
  }

  if (raw.temperature === null) {
    clean.temperature = null;
  } else if (raw.temperature !== undefined) {
    clean.temperature = Math.round(
      clamp(raw.temperature, TEMPERATURE_MIN, TEMPERATURE_MAX, DEFAULT_SETTINGS.temperature) * 100
    ) / 100;
  }

  if (raw.maxTokens === null) {
    clean.maxTokens = null;
  } else if (raw.maxTokens !== undefined) {
    clean.maxTokens = Math.round(
      clamp(raw.maxTokens, MAX_TOKENS_MIN, MAX_TOKENS_MAX, DEFAULT_SETTINGS.maxTokens)
    );
  }

  if (raw.misc && typeof raw.misc === 'object') {
    clean.misc.teacherMode =
      typeof raw.misc.teacherMode === 'boolean'
        ? raw.misc.teacherMode
        : DEFAULT_SETTINGS.misc.teacherMode;
    clean.misc.allowSwearing =
      typeof raw.misc.allowSwearing === 'boolean'
        ? raw.misc.allowSwearing
        : DEFAULT_SETTINGS.misc.allowSwearing;
  }

  return clean;
}

/**
 * Manages persisted settings and strictly isolated per-provider API keys.
 */
export class SettingsManager {
  constructor({ storage = new StorageService(), events = new EventBus() } = {}) {
    this._storage = storage;
    this._events = events;
    this._settings = sanitizeSettings(this._storage.getJson(SETTINGS_KEY, null));

    // Session-only keys live strictly in memory per providerId.
    this._sessionKeys = new Map();
    for (const id of PROVIDER_IDS) {
      this._sessionKeys.set(id, '');
    }

    this._loadRememberedKeys();
  }

  _loadRememberedKeys() {
    const stored = this._storage.getJson(REMEMBERED_KEYS_KEY, null);
    if (!stored || typeof stored !== 'object') return;

    let changed = false;
    const cleaned = {};

    for (const id of PROVIDER_IDS) {
      const value = typeof stored[id] === 'string' ? stored[id].trim() : '';
      if (this._settings.providers[id].rememberApiKey && value) {
        this._sessionKeys.set(id, value);
        cleaned[id] = value;
      } else if (value) {
        // Stale key for a provider with rememberApiKey disabled
        changed = true;
      }
    }

    if (changed) {
      this._writeRememberedKeysObject(cleaned);
    }
  }

  _writeRememberedKeysObject(obj) {
    const keys = Object.keys(obj);
    if (keys.length === 0) {
      this._storage.remove(REMEMBERED_KEYS_KEY);
    } else {
      this._storage.setJson(REMEMBERED_KEYS_KEY, obj);
    }
  }

  _syncRememberedKeys() {
    const remembered = {};
    for (const id of PROVIDER_IDS) {
      if (this._settings.providers[id].rememberApiKey) {
        const key = this._sessionKeys.get(id) || '';
        if (key) {
          remembered[id] = key;
        }
      }
    }
    this._writeRememberedKeysObject(remembered);
  }

  _persistSettings() {
    return this._storage.setJson(SETTINGS_KEY, this._settings);
  }

  _assertProviderId(providerId) {
    if (!PROVIDER_IDS.includes(providerId)) {
      throw new Error(`Unknown provider ID: "${providerId}"`);
    }
  }

  getSecurityNotice() {
    return STORAGE_SECURITY_NOTICE;
  }

  getSnapshot() {
    return {
      provider: this._settings.provider,
      providers: {
        openai: { ...this._settings.providers.openai },
        openrouter: { ...this._settings.providers.openrouter },
        gemini: { ...this._settings.providers.gemini }
      },
      temperature: this._settings.temperature,
      maxTokens: this._settings.maxTokens,
      misc: { ...this._settings.misc }
    };
  }

  getActiveProvider() {
    return this._settings.provider;
  }

  setActiveProvider(providerId) {
    this._assertProviderId(providerId);
    if (this._settings.provider === providerId) return;
    this._settings.provider = providerId;
    this._persistSettings();
    this._events.emit('provider:changed', { providerId });
    this._events.emit('settings:changed', this.getSnapshot());
  }

  getSelectedModel(providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    return this._settings.providers[providerId].model || '';
  }

  setSelectedModel(modelId, providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    const normalized = typeof modelId === 'string' ? modelId.trim() : '';
    if (this._settings.providers[providerId].model === normalized) return;
    this._settings.providers[providerId].model = normalized;
    this._persistSettings();
    this._events.emit('model:changed', { providerId, model: normalized });
    this._events.emit('settings:changed', this.getSnapshot());
  }

  /**
   * Retrieve the API key strictly for the requested providerId.
   * Never falls back to another provider's key.
   */
  getApiKey(providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    return this._sessionKeys.get(providerId) || '';
  }

  isApiKeyRemembered(providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    return Boolean(this._settings.providers[providerId].rememberApiKey);
  }

  /**
   * Returns 'remembered' | 'session' | 'none' for the specified provider.
   */
  getApiKeyMode(providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    const key = this.getApiKey(providerId);
    if (!key) return 'none';
    return this.isApiKeyRemembered(providerId) ? 'remembered' : 'session';
  }

  setApiKey(apiKey, providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    const normalized = typeof apiKey === 'string' ? apiKey.trim() : '';
    this._sessionKeys.set(providerId, normalized);
    this._syncRememberedKeys();
    this._events.emit('apikey:changed', {
      providerId,
      hasKey: Boolean(normalized),
      mode: this.getApiKeyMode(providerId)
    });
  }

  setRememberApiKey(remember, providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    const nextValue = Boolean(remember);
    if (this._settings.providers[providerId].rememberApiKey === nextValue) return;

    this._settings.providers[providerId].rememberApiKey = nextValue;
    this._persistSettings();
    this._syncRememberedKeys();

    this._events.emit('apikey:changed', {
      providerId,
      hasKey: Boolean(this.getApiKey(providerId)),
      mode: this.getApiKeyMode(providerId)
    });
    this._events.emit('settings:changed', this.getSnapshot());
  }

  clearApiKey(providerId = this.getActiveProvider()) {
    this._assertProviderId(providerId);
    this._sessionKeys.set(providerId, '');
    this._syncRememberedKeys();
    this._events.emit('apikey:changed', {
      providerId,
      hasKey: false,
      mode: 'none'
    });
  }

  getTemperature() {
    return this._settings.temperature;
  }

  setTemperature(value) {
    if (value === null || value === '') {
      this._settings.temperature = null;
    } else {
      this._settings.temperature = Math.round(
        clamp(value, TEMPERATURE_MIN, TEMPERATURE_MAX, DEFAULT_SETTINGS.temperature) * 100
      ) / 100;
    }
    this._persistSettings();
    this._events.emit('settings:changed', this.getSnapshot());
  }

  getMaxTokens() {
    return this._settings.maxTokens;
  }

  setMaxTokens(value) {
    if (value === null || value === '') {
      this._settings.maxTokens = null;
    } else {
      this._settings.maxTokens = Math.round(
        clamp(value, MAX_TOKENS_MIN, MAX_TOKENS_MAX, DEFAULT_SETTINGS.maxTokens)
      );
    }
    this._persistSettings();
    this._events.emit('settings:changed', this.getSnapshot());
  }

  isTeacherMode() {
    return Boolean(this._settings.misc.teacherMode);
  }

  setTeacherMode(enabled) {
    const nextValue = Boolean(enabled);
    if (this._settings.misc.teacherMode === nextValue) return;
    this._settings.misc.teacherMode = nextValue;
    this._persistSettings();
    this._events.emit('misc:changed', { ...this._settings.misc });
    this._events.emit('settings:changed', this.getSnapshot());
  }

  isSwearingAllowed() {
    return Boolean(this._settings.misc.allowSwearing);
  }

  setAllowSwearing(enabled) {
    const nextValue = Boolean(enabled);
    if (this._settings.misc.allowSwearing === nextValue) return;
    this._settings.misc.allowSwearing = nextValue;
    this._persistSettings();
    this._events.emit('misc:changed', { ...this._settings.misc });
    this._events.emit('settings:changed', this.getSnapshot());
  }
}
