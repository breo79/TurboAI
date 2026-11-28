import { safeJsonParse } from '../core/utils.js';

/**
 * Normalized provider error across all AI backends.
 */
export class ProviderError extends Error {
  constructor(
    message,
    { providerId = '', status = 0, code = 'provider_error', retryable = false, details = null } = {}
  ) {
    super(message);
    this.name = 'ProviderError';
    this.providerId = providerId;
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.details = details;
  }
}

/**
 * Normalize a discovered model descriptor into a consistent shape.
 */
export function normalizeModelInfo(raw = {}) {
  return {
    id: String(raw.id || ''),
    name: String(raw.name || raw.id || ''),
    description: typeof raw.description === 'string' ? raw.description : '',
    contextLength: Number.isFinite(raw.contextLength) ? raw.contextLength : null,
    maxOutputTokens: Number.isFinite(raw.maxOutputTokens) ? raw.maxOutputTokens : null,
    recommended: Boolean(raw.recommended),
    stability: raw.stability === 'preview' ? 'preview' : 'stable',
    supportsTemperature: raw.supportsTemperature !== false,
    supportsMaxTokens: raw.supportsMaxTokens !== false
  };
}

/**
 * Sort discovered models: recommended stable first, then other stable,
 * then preview/experimental, then alphabetically by name/id.
 */
export function sortDiscoveredModels(models) {
  return [...models].sort((a, b) => {
    if (a.recommended !== b.recommended) {
      return a.recommended ? -1 : 1;
    }
    if (a.stability !== b.stability) {
      return a.stability === 'stable' ? -1 : 1;
    }
    return a.name.localeCompare(b.name);
  });
}

/**
 * Base interface for AI providers.
 */
export class AIProvider {
  constructor({ fetchFn } = {}) {
    this.id = 'base';
    this.name = 'Base Provider';
    this.description = '';
    this.apiKeyPlaceholder = '';
    this.docsUrl = '';
    this.requiresKeyForModels = true;
    this._fetch = typeof fetchFn === 'function' ? fetchFn : (...args) => globalThis.fetch(...args);
  }

  async _requestJson(url, options = {}) {
    if (typeof this._fetch !== 'function') {
      throw new ProviderError('Fetch API is unavailable in this environment.', {
        providerId: this.id,
        code: 'fetch_unavailable'
      });
    }

    let response;
    try {
      response = await this._fetch(url, options);
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new ProviderError('Request was cancelled.', {
          providerId: this.id,
          code: 'aborted'
        });
      }
      throw new ProviderError(
        `Network error communicating with ${this.name}: ${err?.message || 'Request failed'}`,
        {
          providerId: this.id,
          code: 'network_error',
          retryable: true
        }
      );
    }

    const rawText = await response.text();
    const parsed = safeJsonParse(rawText, null);

    if (!response.ok) {
      throw this.normalizeError(response.status, parsed, rawText || response.statusText);
    }

    if (parsed === null) {
      throw new ProviderError(`${this.name} returned an invalid JSON response.`, {
        providerId: this.id,
        status: response.status,
        code: 'invalid_json'
      });
    }

    return parsed;
  }

  /**
   * Query the provider's live model catalog.
   * Subclasses must implement this method without inventing model IDs.
   */
  async discoverModels(_apiKey, _options = {}) {
    throw new Error(`${this.name} must implement discoverModels().`);
  }

  /**
   * Build the HTTP request payload for chat completion.
   */
  buildRequest(_params) {
    throw new Error(`${this.name} must implement buildRequest().`);
  }

  /**
   * Parse the provider's chat completion response into a common shape.
   */
  parseResponse(_data) {
    throw new Error(`${this.name} must implement parseResponse().`);
  }

  /**
   * Convert a non-2xx HTTP response into a normalized ProviderError.
   */
  normalizeError(status, body, fallbackMessage = 'Request failed') {
    const message =
      body?.error?.message ||
      (typeof body?.message === 'string' ? body.message : '') ||
      fallbackMessage ||
      `${this.name} error (${status})`;

    const retryable = status === 429 || status >= 500;
    const code =
      status === 401 || status === 403
        ? 'auth_error'
        : status === 429
          ? 'rate_limit'
          : status === 404
            ? 'not_found'
            : 'api_error';

    return new ProviderError(message, {
      providerId: this.id,
      status,
      code,
      retryable,
      details: body
    });
  }

  /**
   * Execute a chat completion request through the provider's common lifecycle.
   */
  async chat({
    apiKey,
    model,
    messages,
    systemPrompt = '',
    temperature = null,
    maxTokens = null,
    modelInfo = null,
    signal
  }) {
    if (!apiKey || !String(apiKey).trim()) {
      throw new ProviderError(`${this.name} API key is required.`, {
        providerId: this.id,
        status: 401,
        code: 'missing_api_key'
      });
    }
    if (!model || !String(model).trim()) {
      throw new ProviderError(`No ${this.name} model is selected.`, {
        providerId: this.id,
        code: 'missing_model'
      });
    }

    const request = this.buildRequest({
      apiKey: String(apiKey).trim(),
      model: String(model).trim(),
      messages: Array.isArray(messages) ? messages : [],
      systemPrompt,
      temperature,
      maxTokens,
      modelInfo
    });

    const data = await this._requestJson(request.url, {
      method: request.method || 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal
    });

    return this.parseResponse(data, model);
  }
}

/**
 * Registry of available AI providers and their cached discovered model catalogs.
 */
export class ProviderRegistry {
  constructor(providers = []) {
    this._providers = new Map();
    this._modelCache = new Map();
    for (const provider of providers) {
      this.register(provider);
    }
  }

  register(provider) {
    if (!provider || !provider.id) {
      throw new Error('Provider instance must define an id.');
    }
    this._providers.set(provider.id, provider);
  }

  has(id) {
    return this._providers.has(id);
  }

  get(id) {
    return this._providers.get(id) || null;
  }

  list() {
    return [...this._providers.values()];
  }

  getCachedModels(providerId) {
    return this._modelCache.get(providerId) || [];
  }

  setCachedModels(providerId, models) {
    this._modelCache.set(providerId, Array.isArray(models) ? [...models] : []);
  }

  clearCachedModels(providerId) {
    if (providerId) {
      this._modelCache.delete(providerId);
    } else {
      this._modelCache.clear();
    }
  }

  getModelInfo(providerId, modelId) {
    if (!modelId) return null;
    const list = this.getCachedModels(providerId);
    return list.find((m) => m.id === modelId) || null;
  }
}
