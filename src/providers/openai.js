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

const OPENAI_BASE_URL = 'https://api.openai.com/v1';

const NON_CHAT_PATTERNS = [
  /embedding/i,
  /^text-embedding/i,
  /^whisper/i,
  /^tts-/i,
  /^dall-e/i,
  /moderation/i,
  /^babbage/i,
  /^davinci/i,
  /^curie/i,
  /^ada$/i,
  /transcribe/i,
  /realtime/i,
  /^gpt-image/i,
  /^sora/i,
  /^chatgpt-image/i,
  /-audio/i,
  /-search-/i
];

const PREVIEW_PATTERNS = [/preview/i, /alpha/i, /beta/i, /exp/i];
const DATED_SNAPSHOT_PATTERN = /-\d{4}-\d{2}-\d{2}$|-\d{4}$/;

function isReasoningFamily(modelId) {
  return /^o\d/i.test(modelId);
}

function isChatCapableOpenAIModel(modelId) {
  if (!modelId) return false;
  if (NON_CHAT_PATTERNS.some((re) => re.test(modelId))) {
    return false;
  }
  return /^(gpt-|o\d|chatgpt-)/i.test(modelId);
}

export class OpenAIProvider extends AIProvider {
  constructor(options = {}) {
    super(options);
    this.id = 'openai';
    this.name = 'OpenAI';
    this.description = 'Official OpenAI API (GPT & reasoning models).';
    this.apiKeyPlaceholder = 'sk-...';
    this.docsUrl = 'https://platform.openai.com/api-keys';
    this.requiresKeyForModels = true;
  }

  async discoverModels(apiKey, { signal } = {}) {
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      throw new ProviderError('Enter an OpenAI API key to load available models.', {
        providerId: this.id,
        status: 401,
        code: 'missing_api_key'
      });
    }

    const data = await this._requestJson(`${OPENAI_BASE_URL}/models`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${trimmedKey}`
      },
      signal
    });

    const rawList = Array.isArray(data?.data) ? data.data : [];
    const normalized = rawList
      .filter((entry) => isChatCapableOpenAIModel(entry?.id))
      .map((entry) => {
        const id = entry.id;
        const isPreview = PREVIEW_PATTERNS.some((re) => re.test(id));
        const isDatedSnapshot = DATED_SNAPSHOT_PATTERN.test(id);
        const reasoning = isReasoningFamily(id);

        return normalizeModelInfo({
          id,
          name: id,
          description: entry.owned_by ? `Owned by ${entry.owned_by}` : '',
          stability: isPreview ? 'preview' : 'stable',
          recommended: !isPreview && !isDatedSnapshot && !/instruct/i.test(id),
          supportsTemperature: !reasoning,
          supportsMaxTokens: true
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
    const reasoning = isReasoningFamily(model);
    const formattedMessages = formatOpenAICompatibleMessages(
      messages,
      systemPrompt,
      reasoning ? 'developer' : 'system'
    );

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

    const supportsTemp = modelInfo ? modelInfo.supportsTemperature : !reasoning;
    if (supportsTemp && typeof temperature === 'number' && Number.isFinite(temperature)) {
      body.temperature = temperature;
    }

    if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
      if (reasoning || /^gpt-5/i.test(model)) {
        body.max_completion_tokens = Math.round(maxTokens);
      } else {
        body.max_tokens = Math.round(maxTokens);
      }
    }

    return {
      url: `${OPENAI_BASE_URL}/chat/completions`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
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
      stream: true,
      stream_options: { include_usage: true }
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
      throw new ProviderError('OpenAI returned malformed stream data.', {
        providerId: this.id,
        code: 'stream_parse_error'
      });
    }

    if (parsed.error) {
      throw this.normalizeError(parsed.error.status || 500, parsed, parsed.error.message);
    }

    const choice = Array.isArray(parsed.choices) ? parsed.choices[0] : null;
    const rawDelta = choice?.delta?.content;

    let textDelta = '';
    if (typeof rawDelta === 'string') {
      textDelta = rawDelta;
    } else if (Array.isArray(rawDelta)) {
      textDelta = rawDelta
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('');
    }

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
    const rawContent = choice?.message?.content;
    const toolCalls = normalizeOpenAIToolCalls(choice?.message?.tool_calls);

    let content = '';
    if (typeof rawContent === 'string') {
      content = rawContent;
    } else if (Array.isArray(rawContent)) {
      content = rawContent
        .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
        .map((part) => part.text)
        .join('\n');
    }

    if (!content.trim() && toolCalls.length === 0) {
      throw new ProviderError('OpenAI returned an empty response.', {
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
    const apiMessage = body?.error?.message || fallbackMessage;
    if (status === 401) {
      return new ProviderError(`OpenAI authentication failed: ${apiMessage}`, {
        providerId: this.id,
        status,
        code: 'auth_error',
        details: body
      });
    }
    if (status === 429) {
      return new ProviderError(`OpenAI rate limit or quota exceeded: ${apiMessage}`, {
        providerId: this.id,
        status,
        code: 'rate_limit',
        retryable: true,
        details: body
      });
    }
    return super.normalizeError(status, body, apiMessage);
  }
}
