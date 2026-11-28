import { safeJsonParse } from '../core/utils.js';
import {
  AIProvider,
  ProviderError,
  extractOpenAIStreamToolDeltas,
  formatOpenAICompatibleMessages,
  normalizeModelInfo,
  normalizeOpenAIToolCalls,
  sortDiscoveredModels
} from './provider.js';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

const PREVIEW_PATTERNS = [/preview/i, /beta/i, /alpha/i, /experimental/i, /exp\b/i];

function isTextOutputModel(entry) {
  if (!entry || !entry.id) return false;
  const outputModalities = entry?.architecture?.output_modalities;
  if (Array.isArray(outputModalities) && outputModalities.length > 0) {
    return outputModalities.includes('text');
  }
  const modality = entry?.architecture?.modality;
  if (typeof modality === 'string' && modality.includes('->')) {
    const outPart = modality.split('->')[1] || '';
    return outPart.includes('text');
  }
  return true;
}

export class OpenRouterProvider extends AIProvider {
  constructor(options = {}) {
    super(options);
    this.id = 'openrouter';
    this.name = 'OpenRouter';
    this.description = 'Unified gateway across multiple AI model families.';
    this.apiKeyPlaceholder = 'sk-or-v1-...';
    this.docsUrl = 'https://openrouter.ai/keys';
    this.requiresKeyForModels = false;
  }

  async discoverModels(apiKey = '', { signal } = {}) {
    const headers = {};
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (trimmedKey) {
      headers.Authorization = `Bearer ${trimmedKey}`;
    }

    const data = await this._requestJson(`${OPENROUTER_BASE_URL}/models`, {
      method: 'GET',
      headers,
      signal
    });

    const rawList = Array.isArray(data?.data) ? data.data : [];
    const normalized = rawList
      .filter((entry) => isTextOutputModel(entry))
      .map((entry) => {
        const id = entry.id;
        const name = entry.name || id;
        const supportedParams = Array.isArray(entry.supported_parameters)
          ? entry.supported_parameters
          : null;

        const isPreview =
          PREVIEW_PATTERNS.some((re) => re.test(id)) ||
          PREVIEW_PATTERNS.some((re) => re.test(name));
        const isRoutingAlias = /:free$|:extended$|:nitro$|:floor$/i.test(id) || id === 'openrouter/auto';

        return normalizeModelInfo({
          id,
          name,
          description: typeof entry.description === 'string' ? entry.description : '',
          contextLength: Number.isFinite(entry.context_length) ? entry.context_length : null,
          maxOutputTokens: Number.isFinite(entry?.top_provider?.max_completion_tokens)
            ? entry.top_provider.max_completion_tokens
            : null,
          stability: isPreview ? 'preview' : 'stable',
          recommended: !isPreview && !isRoutingAlias,
          supportsTemperature: supportedParams ? supportedParams.includes('temperature') : true,
          supportsMaxTokens: supportedParams ? supportedParams.includes('max_tokens') : true
        });
      });

    return sortDiscoveredModels(normalized);
  }

  buildRequest({
    apiKey,
    model,
    messages,
    systemPrompt = '',
    temperature = null,
    maxTokens = null,
    modelInfo = null,
    tools = null
  }) {
    const formattedMessages = formatOpenAICompatibleMessages(messages, systemPrompt, 'system');

    const body = {
      model,
      messages: formattedMessages
    };

    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description,
          parameters: t.parameters || { type: 'object', properties: {} }
        }
      }));
      body.tool_choice = 'auto';
    }

    const supportsTemp = modelInfo ? modelInfo.supportsTemperature : true;
    if (supportsTemp && typeof temperature === 'number' && Number.isFinite(temperature)) {
      body.temperature = temperature;
    }

    const supportsMax = modelInfo ? modelInfo.supportsMaxTokens : true;
    if (supportsMax && typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
      body.max_tokens = Math.round(maxTokens);
    }

    const referer =
      typeof globalThis.location?.origin === 'string' && globalThis.location.origin !== 'null'
        ? globalThis.location.origin
        : 'https://turbowarp.org';

    return {
      url: `${OPENROUTER_BASE_URL}/chat/completions`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        'HTTP-Referer': referer,
        'X-Title': 'TurboAI'
      },
      body
    };
  }

  buildStreamRequest(params) {
    const request = this.buildRequest(params);
    request.headers = {
      ...request.headers,
      Accept: 'text/event-stream'
    };
    request.body = {
      ...request.body,
      stream: true
    };
    return request;
  }

  parseStreamEvent({ data }) {
    const trimmed = typeof data === 'string' ? data.trim() : '';
    if (!trimmed) return null;
    if (trimmed === '[DONE]') {
      return { done: true };
    }

    const parsed = safeJsonParse(trimmed, null);
    if (parsed === null) {
      throw new ProviderError('OpenRouter returned malformed stream data.', {
        providerId: this.id,
        code: 'stream_parse_error'
      });
    }

    if (parsed.error) {
      throw this.normalizeError(
        parsed.error.code || 500,
        parsed,
        parsed.error.message || 'OpenRouter stream error'
      );
    }

    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
    if (choice?.finish_reason === 'error') {
      throw new ProviderError('OpenRouter stream terminated with an error.', {
        providerId: this.id,
        code: 'stream_error',
        details: parsed
      });
    }

    const textDelta = typeof choice?.delta?.content === 'string' ? choice.delta.content : '';
    const toolCallDeltas = extractOpenAIStreamToolDeltas(choice?.delta?.tool_calls);

    return {
      textDelta,
      toolCallDeltas,
      finishReason: choice?.finish_reason || null,
      model: parsed.model || null,
      usage: parsed.usage || null,
      done: false
    };
  }

  parseResponse(data, requestedModel = '') {
    const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
    const content = typeof choice?.message?.content === 'string' ? choice.message.content : '';
    const toolCalls = normalizeOpenAIToolCalls(choice?.message?.tool_calls);

    if (!content.trim() && toolCalls.length === 0) {
      throw new ProviderError('OpenRouter returned an empty response.', {
        providerId: this.id,
        code: 'empty_response',
        details: data
      });
    }

    return {
      content,
      finishReason: choice?.finish_reason || 'stop',
      usage: data?.usage || null,
      model: data?.model || requestedModel,
      toolCalls
    };
  }

  normalizeError(status, body, fallbackMessage) {
    const rawMeta = body?.error?.metadata?.raw;
    const baseMsg = body?.error?.message || fallbackMessage;
    const message = rawMeta ? `${baseMsg} (${rawMeta})` : baseMsg;

    if (status === 401) {
      return new ProviderError(`OpenRouter authentication failed: ${message}`, {
        providerId: this.id,
        status,
        code: 'auth_error',
        details: body
      });
    }
    if (status === 402) {
      return new ProviderError(`OpenRouter credits exhausted: ${message}`, {
        providerId: this.id,
        status,
        code: 'insufficient_credits',
        details: body
      });
    }
    return super.normalizeError(status, body, message);
  }
}
