import { safeJsonParse } from './utils.js';

export const SETTINGS_KEY = 'turboai:v1:settings';
export const REMEMBERED_KEYS_KEY = 'turboai:v1:remembered_api_keys_unencrypted';
export const WINDOW_GEOMETRY_KEY = 'turboai:v1:window_geometry';

export const STORAGE_SECURITY_NOTICE =
  'Remembered API keys are stored unencrypted in browser localStorage and can be read by scripts on the same origin.';

/**
 * Safe wrapper around localStorage that gracefully degrades when storage
 * is unavailable or restricted.
 */
export class StorageService {
  constructor(storage = null) {
    if (storage) {
      this._storage = storage;
    } else {
      try {
        this._storage = typeof globalThis.localStorage !== 'undefined'
          ? globalThis.localStorage
          : null;
      } catch {
        this._storage = null;
      }
    }
  }

  isAvailable() {
    if (!this._storage) return false;
    try {
      const probeKey = 'turboai:__probe__';
      this._storage.setItem(probeKey, '1');
      this._storage.removeItem(probeKey);
      return true;
    } catch {
      return false;
    }
  }

  getJson(key, fallback = null) {
    if (!this._storage) return fallback;
    try {
      const raw = this._storage.getItem(key);
      if (raw === null) return fallback;
      const parsed = safeJsonParse(raw, fallback);
      return parsed === null ? fallback : parsed;
    } catch {
      return fallback;
    }
  }

  setJson(key, value) {
    if (!this._storage) return false;
    try {
      this._storage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  }

  remove(key) {
    if (!this._storage) return false;
    try {
      this._storage.removeItem(key);
      return true;
    } catch {
      return false;
    }
  }
}
