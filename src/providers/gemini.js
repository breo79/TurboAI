import { safeJsonParse } from '../core/utils.js';
import {
  AIProvider,
  ProviderError,
  normalizeModelInfo,
  sortDiscoveredModels
} from './provider.js';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

const PREVIEW_PATTERNS = [/-exp/i, /experimental/i, /preview/i, /learnlm/i];
const NON_CHAT_PATTERNS = [/embedding/i, /imagen/i, /veo/i, /aqa/i, /tts/i];

function stripModelPrefix(name) {
  return String(name || '').replace(/^models\//, '');
}

function sanitizeGeminiSchema(schema) {
  if (!schema || typeof schema !== 'object') return schema;
  if (Array.isArray(schema)) return schema.map(sanitizeGeminiSchema);

  const out = {};
  for (const [key, val] of Object.entries(schema)) {
    if (key === 'additionalProperties') continue;
    if (key === 'properties' && val && typeof val === 'object') {
      const props = {};
      for (const [pKey, pVal] of Object.entries(val)) {
        props[pKey] = sanitizeGeminiSchema(pVal);
      }
      out.properties = props;
    } else if (key === 'items') {
      out.items = sanitizeGeminiSchema(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

export class GeminiProvider extends AIProvider {
  constructor(options = {}) {
    super(options);
    this.id = 'gemini';
    this.name = 'Google Gemini';
    this.description = 'Google Gemini Developer API.';
    this.apiKeyPlaceholder = 'AIza...';
    this.docsUrl = 'https://aistudio.google.com/apikey';
    this.requiresKeyForModels = true;
  }

  async discoverModels(apiKey, { signal } = {}) {
    const trimmedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    if (!trimmedKey) {
      throw new ProviderError('Enter a Google Gemini API key to load available models.', {
        providerId: this.id,
        status: 401,
        code: 'missing_api_key'
      });
    }

    const data = await this._requestJson(`${GEMINI_BASE_URL}/models`, {
      method: 'GET',
      headers: {
        'x-goog-api-key': trimmedKey
      },
      signal
    });

    const rawList = Array.isArray(data?.models) ? data.models : [];
    const normalized = rawList
      .filter((entry) => {
        const methods = entry?.supportedGenerationMethods;
        if (!Array.isArray(methods) || !methods.includes('generateContent')) {
          return false;
        }
        const id = stripModelPrefix(entry.name);
        return !NON_CHAT_PATTERNS.some((re) => re.test(id));
      })
      .map((entry) => {
        const id = stripModelPrefix(entry.name);
        const isPreview = PREVIEW_PATTERNS.some((re) => re.test(id));

        return normalizeModelInfo({
          id,
          name: entry.displayName || id,
          description: typeof entry.description === 'string' ? entry.description : '',
          contextLength: Number.isFinite(entry.inputTokenLimit) ? entry.inputTokenLimit : null,
          maxOutputTokens: Number.isFinite(entry.outputTokenLimit) ? entry.outputTokenLimit : null,
          stability: isPreview ? 'preview' : 'stable',
          recommended: !isPreview && /^gemini-/i.test(id),
          supportsTemperature: true,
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
    tools = null
  }) {
    const cleanModel = stripModelPrefix(model);
    const contents = [];

    for (const msg of messages) {
      if (!msg) continue;
      if (msg.role === 'tool') {
        const parsedContent =
          typeof msg.content === 'string' ? safeJsonParse(msg.content, { result: msg.content }) : msg.content;
        const responsePart = {
          functionResponse: {
            name: msg.name || 'tool',
            response: parsedContent && typeof parsedContent === 'object' ? parsedContent : { result: parsedContent }
          }
        };
        const prev = contents[contents.length - 1];
        if (prev && prev.role === 'user' && prev.parts.every((p) => p.functionResponse)) {
          prev.parts.push(responsePart);
        } else {
          contents.push({ role: 'user', parts: [responsePart] });
        }
        continue;
      }

      if (msg.role === 'assistant' && Array.isArray(msg.toolCalls) && msg.toolCalls.length > 0) {
        const parts = [];
        if (msg.content) parts.push({ text: String(msg.content) });
        for (const tc of msg.toolCalls) {
          const part = {
            functionCall: {
              name: tc.name,
              args: tc.arguments && typeof tc.arguments === 'object' ? tc.arguments : {}
            }
          };
          if (tc.thoughtSignature) {
            part.thoughtSignature = tc.thoughtSignature;
          }
          parts.push(part);
        }
        contents.push({ role: 'model', parts });
        continue;
      }

      if ((msg.role === 'user' || msg.role === 'assistant') && msg.content) {
        contents.push({
          role: msg.role === 'assistant' ? 'model' : 'user',
          parts: [{ text: String(msg.content) }]
        });
      }
    }

    const body = { contents };

    if (Array.isArray(tools) && tools.length > 0) {
      body.tools = [
        {
          functionDeclarations: tools.map((t) => ({
            name: t.name,
            description: t.description,
            parameters: sanitizeGeminiSchema(t.parameters || { type: 'object', properties: {} })
          }))
        }
      ];
    }

    if (systemPrompt && systemPrompt.trim()) {
      body.systemInstruction = {
        parts: [{ text: systemPrompt.trim() }]
      };
    }

    const generationConfig = {};
    if (typeof temperature === 'number' && Number.isFinite(temperature)) {
      generationConfig.temperature = temperature;
    }
    if (typeof maxTokens === 'number' && Number.isFinite(maxTokens) && maxTokens > 0) {
      generationConfig.maxOutputTokens = Math.round(maxTokens);
    }
    if (Object.keys(generationConfig).length > 0) {
      body.generationConfig = generationConfig;
    }

    return {
      url: `${GEMINI_BASE_URL}/models/${encodeURIComponent(cleanModel)}:generateContent`,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body
    };
  }

  buildStreamRequest(params) {
    const cleanModel = stripModelPrefix(params.model);
    const request = this.buildRequest(params);
    return {
      ...request,
      url: `${GEMINI_BASE_URL}/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`,
      headers: {
        ...request.headers,
        Accept: 'text/event-stream'
      }
    };
  }

  parseStreamEvent({ data }) {
    const trimmed = typeof data === 'string' ? data.trim() : '';
    if (!trimmed) return null;
    if (trimmed === '[DONE]') {
      return { done: true };
    }

    const parsed = safeJsonParse(trimmed, null);
    if (parsed === null) {
      throw new ProviderError('Gemini returned malformed stream data.', {
        providerId: this.id,
        code: 'stream_parse_error'
      });
    }

    if (parsed.error) {
      throw this.normalizeError(
        parsed.error.code || 500,
        parsed,
        parsed.error.message || 'Gemini stream error'
      );
    }

    if (parsed?.promptFeedback?.blockReason) {
      throw new ProviderError(
        `Gemini blocked the request (${parsed.promptFeedback.blockReason}).`,
        {
          providerId: this.id,
          code: 'content_blocked',
          details: parsed
        }
      );
    }

    const candidate = Array.isArray(parsed?.candidates) ? parsed.candidates[0] : null;
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];

    let hasThinking = false;
    const visibleParts = [];
    const toolCalls = [];
    for (const part of parts) {
      if (!part) continue;
      if (part.thought) {
        hasThinking = true;
      } else if (part.functionCall && part.functionCall.name) {
        toolCalls.push({
          id: `gemini_call_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments:
            part.functionCall.args && typeof part.functionCall.args === 'object'
              ? part.functionCall.args
              : {},
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {})
        });
      } else if (typeof part.text === 'string') {
        visibleParts.push(part.text);
      }
    }

    return {
      textDelta: visibleParts.join(''),
      toolCalls: toolCalls.length > 0 ? toolCalls : null,
      thinking: hasThinking && visibleParts.length === 0 && toolCalls.length === 0,
      finishReason: candidate?.finishReason || null,
      usage: parsed.usageMetadata || null,
      model: parsed.modelVersion || null,
      done: false
    };
  }

  parseResponse(data, requestedModel = '') {
    if (data?.promptFeedback?.blockReason) {
      throw new ProviderError(
        `Gemini blocked the request (${data.promptFeedback.blockReason}).`,
        {
          providerId: this.id,
          code: 'content_blocked',
          details: data
        }
      );
    }

    const candidate = Array.isArray(data?.candidates) ? data.candidates[0] : null;
    const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
    const content = parts
      .filter((part) => part && typeof part.text === 'string' && !part.thought)
      .map((part) => part.text)
      .join('\n');

    const toolCalls = [];
    for (const part of parts) {
      if (part?.functionCall?.name) {
        toolCalls.push({
          id: `gemini_call_${toolCalls.length}`,
          name: part.functionCall.name,
          arguments:
            part.functionCall.args && typeof part.functionCall.args === 'object'
              ? part.functionCall.args
              : {},
          ...(part.thoughtSignature ? { thoughtSignature: part.thoughtSignature } : {})
        });
      }
    }

    if (!content.trim() && toolCalls.length === 0) {
      throw new ProviderError('Gemini returned an empty response.', {
        providerId: this.id,
        code: 'empty_response',
        details: data
      });
    }

    return {
      content,
      finishReason: candidate?.finishReason || 'STOP',
      usage: data?.usageMetadata || null,
      model: data?.modelVersion || stripModelPrefix(requestedModel),
      toolCalls
    };
  }

  normalizeError(status, body, fallbackMessage) {
    const apiMessage = body?.error?.message || fallbackMessage;
    if (status === 400 && /api key/i.test(apiMessage)) {
      return new ProviderError(`Gemini API key rejected: ${apiMessage}`, {
        providerId: this.id,
        status: 401,
        code: 'auth_error',
        details: body
      });
    }
    return super.normalizeError(status, body, apiMessage);
  }
}
