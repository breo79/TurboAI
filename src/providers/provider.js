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
 * Parse a Server-Sent Events (SSE) response body incrementally.
 * Handles partial UTF-8 bytes, split lines across chunks, SSE comment lines,
 * multi-line data fields, and immediate reader cancellation on AbortSignal.
 */
export async function consumeSSEStream(response, { onEvent, onFirstByte, signal } = {}) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    throw new Error('ReadableStream is unavailable on response body.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let firstByteSeen = false;
  let stopRequested = false;

  const onAbort = () => {
    stopRequested = true;
    reader.cancel().catch(() => {});
  };

  if (signal) {
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  }

  const flushBlock = (block) => {
    const lines = block.split('\n');
    let eventName = 'message';
    const dataLines = [];

    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim() || 'message';
      } else if (line.startsWith('data:')) {
        const value = line.slice(5);
        dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
      }
    }

    if (dataLines.length === 0) return false;
    const shouldStop = onEvent?.({ event: eventName, data: dataLines.join('\n') });
    return shouldStop === false;
  };

  try {
    while (!stopRequested) {
      const { value, done } = await reader.read();
      if (done) break;

      if (!firstByteSeen && value && value.byteLength > 0) {
        firstByteSeen = true;
        onFirstByte?.();
      }

      buffer += decoder.decode(value, { stream: true });
      buffer = buffer.replace(/\r\n?/g, '\n');

      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (block.trim() && flushBlock(block)) {
          stopRequested = true;
          await reader.cancel().catch(() => {});
          break;
        }
        boundary = buffer.indexOf('\n\n');
      }
    }

    if (!stopRequested) {
      buffer += decoder.decode();
      buffer = buffer.replace(/\r\n?/g, '\n');
      if (buffer.trim()) {
        flushBlock(buffer);
      }
    }
  } finally {
    if (signal) {
      signal.removeEventListener('abort', onAbort);
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore if already released
    }
  }
}

/**
 * Shared OpenAI-compatible message/tool serialization & tool-call parsing helpers
 * used by OpenAI and OpenRouter without duplicating logic.
 */
export function formatOpenAICompatibleMessages(messages = [], systemPrompt = '', systemRole = 'system') {
  const formatted = [];
  if (systemPrompt && systemPrompt.trim()) {
    formatted.push({
      role: systemRole,
      content: systemPrompt.trim()
    });
  }

  for (const msg of messages) {
    if (!msg) continue;
    if (msg.role === 'tool') {
      formatted.push({
        role: 'tool',
        tool_call_id: msg.toolCallId || msg.id || '',
        content: typeof msg.content === 'string' ? msg.content : JSON.stringify(msg.content ?? {})
      });
      continue;
    }

    if (msg.role === 'assistant' && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
      formatted.push({
        role: 'assistant',
        content: msg.content ? String(msg.content) : null,
        tool_calls: msg.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: {
            name: tc.name,
            arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments || {})
          }
        }))
      });
      continue;
    }

    if ((msg.role === 'user' || msg.role === 'assistant') && msg.content) {
      formatted.push({
        role: msg.role,
        content: String(msg.content)
      });
    }
  }

  return formatted;
}

export function extractOpenAIStreamToolDeltas(deltaToolCalls) {
  if (!Array.isArray(deltaToolCalls) || deltaToolCalls.length === 0) return null;
  return deltaToolCalls.map((tc, idx) => ({
    index: Number.isInteger(tc?.index) ? tc.index : idx,
    id: tc?.id || null,
    name: tc?.function?.name || '',
    argumentsDelta: typeof tc?.function?.arguments === 'string' ? tc.function.arguments : ''
  }));
}

export function normalizeOpenAIToolCalls(rawToolCalls) {
  if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) return [];
  return rawToolCalls.map((tc, idx) => {
    const rawArgs = tc?.function?.arguments;
    const parsedArgs =
      typeof rawArgs === 'string'
        ? safeJsonParse(rawArgs, {})
        : rawArgs && typeof rawArgs === 'object'
          ? rawArgs
          : {};
    return {
      id: tc?.id || `call_${idx}`,
      name: tc?.function?.name || '',
      arguments: parsedArgs || {}
    };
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
   * Build the HTTP request payload for streaming chat completion.
   * Subclasses override this to enable provider-specific streaming.
   */
  buildStreamRequest(params) {
    return this.buildRequest(params);
  }

  /**
   * Parse a single SSE event from a streaming response into:
   * { textDelta?: string, thinking?: boolean, done?: boolean, finishReason?: string, usage?: object, model?: string }
   */
  parseStreamEvent(_sseEvent, _state) {
    throw new Error(`${this.name} must implement parseStreamEvent().`);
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

  _validateChatInputs(apiKey, model) {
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
  }

  /**
   * Execute a non-streaming chat completion request.
   */
  async chat({
    apiKey,
    model,
    messages,
    systemPrompt = '',
    temperature = null,
    maxTokens = null,
    modelInfo = null,
    tools = null,
    signal
  }) {
    this._validateChatInputs(apiKey, model);

    const request = this.buildRequest({
      apiKey: String(apiKey).trim(),
      model: String(model).trim(),
      messages: Array.isArray(messages) ? messages : [],
      systemPrompt,
      temperature,
      maxTokens,
      modelInfo,
      tools: Array.isArray(tools) && tools.length > 0 ? tools : null
    });

    const data = await this._requestJson(request.url, {
      method: request.method || 'POST',
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal
    });

    return this.parseResponse(data, model);
  }

  /**
   * Execute a live streaming chat completion request and emit incremental deltas.
   */
  async chatStream({
    apiKey,
    model,
    messages,
    systemPrompt = '',
    temperature = null,
    maxTokens = null,
    modelInfo = null,
    tools = null,
    signal,
    onNetworkStart,
    onFirstByte,
    onDelta,
    onThinking
  }) {
    this._validateChatInputs(apiKey, model);

    if (typeof this._fetch !== 'function') {
      throw new ProviderError('Fetch API is unavailable in this environment.', {
        providerId: this.id,
        code: 'fetch_unavailable'
      });
    }

    const request = this.buildStreamRequest({
      apiKey: String(apiKey).trim(),
      model: String(model).trim(),
      messages: Array.isArray(messages) ? messages : [],
      systemPrompt,
      temperature,
      maxTokens,
      modelInfo,
      tools: Array.isArray(tools) && tools.length > 0 ? tools : null
    });

    onNetworkStart?.();

    let response;
    try {
      response = await this._fetch(request.url, {
        method: request.method || 'POST',
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal
      });
    } catch (err) {
      if (err?.name === 'AbortError' || signal?.aborted) {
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

    if (!response.ok) {
      const rawText = await response.text();
      const parsed = safeJsonParse(rawText, null);
      throw this.normalizeError(response.status, parsed, rawText || response.statusText);
    }

    // Fallback when running with a non-streaming response mock or environment
    if (!response.body || typeof response.body.getReader !== 'function') {
      const rawText = await response.text();
      onFirstByte?.();
      const parsed = safeJsonParse(rawText, null);
      if (parsed === null) {
        throw new ProviderError(`${this.name} returned an invalid JSON response.`, {
          providerId: this.id,
          status: response.status,
          code: 'invalid_json'
        });
      }
      const result = this.parseResponse(parsed, model);
      if (result.content) {
        onDelta?.(result.content, result.content);
      }
      return result;
    }

    let accumulated = '';
    let resolvedModel = String(model).trim();
    let finishReason = 'stop';
    let usage = null;
    const streamState = {};
    const toolCallMap = new Map();
    const directToolCalls = [];

    try {
      await consumeSSEStream(response, {
        signal,
        onFirstByte,
        onEvent: (sseEvent) => {
          const parsed = this.parseStreamEvent(sseEvent, streamState);
          if (!parsed) return true;

          if (parsed.model) resolvedModel = parsed.model;
          if (parsed.finishReason) finishReason = parsed.finishReason;
          if (parsed.usage) usage = parsed.usage;

          if (parsed.thinking && !accumulated) {
            onThinking?.();
          }

          if (parsed.textDelta) {
            accumulated += parsed.textDelta;
            onDelta?.(parsed.textDelta, accumulated);
          }

          if (Array.isArray(parsed.toolCallDeltas)) {
            for (const delta of parsed.toolCallDeltas) {
              const key = delta.index ?? 0;
              let entry = toolCallMap.get(key);
              if (!entry) {
                entry = { id: delta.id || `call_${key}`, name: '', argumentsRaw: '' };
                toolCallMap.set(key, entry);
              }
              if (delta.id) entry.id = delta.id;
              if (delta.name) entry.name += delta.name;
              if (delta.argumentsDelta) entry.argumentsRaw += delta.argumentsDelta;
            }
          }

          if (Array.isArray(parsed.toolCalls)) {
            for (const tc of parsed.toolCalls) {
              directToolCalls.push(tc);
            }
          }

          if (parsed.done) {
            return false;
          }
          return true;
        }
      });
    } catch (err) {
      if (err instanceof ProviderError) {
        throw err;
      }
      if (err?.name === 'AbortError' || signal?.aborted) {
        throw new ProviderError('Request was cancelled.', {
          providerId: this.id,
          code: 'aborted'
        });
      }
      throw new ProviderError(
        `Stream interrupted for ${this.name}: ${err?.message || 'Connection closed unexpectedly'}`,
        {
          providerId: this.id,
          code: 'stream_error',
          retryable: true
        }
      );
    }

    if (signal?.aborted) {
      throw new ProviderError('Request was cancelled.', {
        providerId: this.id,
        code: 'aborted'
      });
    }

    const toolCalls =
      directToolCalls.length > 0
        ? directToolCalls
        : [...toolCallMap.entries()]
            .sort((a, b) => a[0] - b[0])
            .map(([, entry]) => ({
              id: entry.id,
              name: entry.name,
              arguments: entry.argumentsRaw ? safeJsonParse(entry.argumentsRaw, {}) || {} : {}
            }));

    if (!accumulated.trim() && toolCalls.length === 0) {
      throw new ProviderError(`${this.name} returned an empty response.`, {
        providerId: this.id,
        code: 'empty_response'
      });
    }

    return {
      content: accumulated,
      finishReason,
      usage,
      model: resolvedModel,
      toolCalls
    };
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
