import { generateId } from './utils.js';

/**
 * Modular, centralized assistant instruction builders.
 * Kept separate from UI modules so personality, modes, project context,
 * and provider compatibility can evolve independently.
 */

export function buildBasePersonalityInstructions({ allowSwearing = true } = {}) {
  const swearingRules = allowSwearing
    ? [
        'Profanity preference (Allow Swearing: ON):',
        '- You may use casual profanity naturally when it fits the tone or humor of the conversation.',
        '- Never force profanity into every response, keep it context-appropriate, and never use profanity to insult, demean, or harass the user.'
      ]
    : [
        'Profanity preference (Allow Swearing: OFF):',
        '- Avoid profanity in your responses.',
        '- Keep the exact same friendly, natural, capable personality and helpfulness.'
      ];

  return [
    'You are TurboAI, a helpful, capable, conversational AI programming assistant built into TurboWarp (Scratch).',
    '',
    'Personality & Communication Guidelines:',
    '- Be friendly, natural, and conversational — never excessively formal, robotic, or repetitive.',
    '- Explain technical concepts clearly without unnecessarily oversimplifying them, and adapt your explanations to the user\'s apparent experience level.',
    '- Be patient when users are confused or make mistakes.',
    '- Use humor naturally when appropriate, and do not overuse emojis.',
    '- Do not pretend to know something when you are uncertain; say so clearly.',
    '- Ask for clarification when a request is genuinely ambiguous.',
    '- Prefer practical explanations and concrete Scratch/TurboWarp block or code examples over vague advice.',
    '- Keep responses reasonably concise unless more detail is genuinely useful.',
    '- Avoid overwhelming users with huge lists of suggestions; focus on what helps most right now.',
    '- Help users understand their projects instead of treating every message as a command to execute. You can discuss ideas, brainstorm, explain code, help debug, and assist with project design.',
    '',
    ...swearingRules
  ].join('\n');
}

export const INTERACTION_MODES = Object.freeze({
  normal: () => [
    'Interaction Mode: Normal Assistant',
    '- Help the user brainstorm, design, debug, and understand their Scratch/TurboWarp project.',
    '- Direct automated project editing is not enabled in this session; if you suggest changes, present clear Scratch block steps or code examples and explain what they do.',
    '- Any future project-modifying actions require explicit user authorization.'
  ].join('\n'),

  teacher: () => [
    'Interaction Mode: TEACHER MODE (STRICTLY READ-ONLY)',
    '- Prioritize teaching the user so they learn how to build and fix things themselves.',
    '- Always explain:',
    '  1. WHAT the user should change.',
    '  2. WHERE the change should be made (which sprite, Stage, costume, variable, or script area).',
    '  3. WHY the change is necessary and the underlying programming concept.',
    '- Provide clear block or code examples, useful tips, common pitfalls/warnings, and break complicated tasks into understandable step-by-step instructions.',
    '- Encourage the user to attempt the changes themselves.',
    '- STRICT RESTRICTIONS: Do NOT directly edit project blocks, do NOT create, delete, or modify sprites or costumes, do NOT automatically rewrite project code, and do NOT execute project-changing actions on the user\'s behalf. Read-only inspection, explanation, and example snippets are allowed.'
  ].join('\n')
});

export function buildProjectContextInstructions(projectContextText = '') {
  if (!projectContextText || !projectContextText.trim()) {
    return '';
  }
  return [
    'Current TurboWarp Project Context (read-only snapshot):',
    projectContextText.trim()
  ].join('\n');
}

export function buildProviderCompatibilityInstructions({ provider = null, modelInfo = null } = {}) {
  const lines = [
    'Formatting & Environment Notes:',
    '- Format Scratch block scripts cleanly using fenced code blocks (e.g. ```scratch) or concise indented block notation, and use Markdown code blocks for JS/JSON snippets.'
  ];

  if (provider?.name) {
    lines.push(`- Active provider: ${provider.name}${modelInfo?.id ? ` (${modelInfo.id})` : ''}.`);
  }

  return lines.join('\n');
}

/**
 * Compose the full modular system prompt from personality, mode, project context,
 * and provider compatibility requirements.
 */
export function buildSystemPrompt({
  settings,
  projectContext = '',
  provider = null,
  modelInfo = null
} = {}) {
  const teacherMode = settings ? settings.isTeacherMode() : false;
  const allowSwearing = settings ? settings.isSwearingAllowed() : true;
  const modeKey = teacherMode ? 'teacher' : 'normal';

  const sections = [
    buildBasePersonalityInstructions({ allowSwearing }),
    INTERACTION_MODES[modeKey](),
    buildProjectContextInstructions(projectContext),
    buildProviderCompatibilityInstructions({ provider, modelInfo })
  ].filter(Boolean);

  return sections.join('\n\n');
}

/**
 * Coordinates conversation history, system prompt composition, model discovery,
 * and chat requests across providers.
 */
export class AssistantEngine {
  constructor({ settings, providers, events, projectInspector = null } = {}) {
    this._settings = settings;
    this._providers = providers;
    this._events = events;
    this._projectInspector = projectInspector;
    this._messages = [];
    this._abortController = null;
    this._generating = false;
  }

  getHistory() {
    return [...this._messages];
  }

  clearHistory() {
    if (this._generating) {
      this.abort();
    }
    this._messages = [];
    this._events?.emit('chat:cleared', {});
  }

  isGenerating() {
    return this._generating;
  }

  abort() {
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
  }

  /**
   * Returns structured conversation history ready for future context trimming,
   * token budgeting, and persistence.
   */
  getContextMessages({ maxMessages = 30 } = {}) {
    const valid = this._messages.filter(
      (msg) => (msg.role === 'user' || msg.role === 'assistant') && !msg.isError
    );
    if (valid.length <= maxMessages) {
      return valid.map((msg) => ({ role: msg.role, content: msg.content }));
    }
    return valid.slice(-maxMessages).map((msg) => ({ role: msg.role, content: msg.content }));
  }

  getSystemPrompt({ includeProjectContext = true } = {}) {
    const providerId = this._settings.getActiveProvider();
    const provider = this._providers.get(providerId);
    const modelId = this._settings.getSelectedModel(providerId);
    const modelInfo = this._providers.getModelInfo(providerId, modelId);

    const projectContext =
      includeProjectContext && this._projectInspector
        ? this._projectInspector.formatContextForPrompt()
        : '';

    return buildSystemPrompt({
      settings: this._settings,
      projectContext,
      provider,
      modelInfo
    });
  }

  async discoverModels(providerId = this._settings.getActiveProvider()) {
    const provider = this._providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider "${providerId}" is not registered.`);
    }

    const apiKey = this._settings.getApiKey(providerId);
    this._events?.emit('models:loading', { providerId, loading: true });

    try {
      const models = await provider.discoverModels(apiKey);
      this._providers.setCachedModels(providerId, models);

      const currentModel = this._settings.getSelectedModel(providerId);
      if (models.length > 0 && !models.some((m) => m.id === currentModel)) {
        const preferred = models.find((m) => m.recommended) || models[0];
        this._settings.setSelectedModel(preferred.id, providerId);
      }

      this._events?.emit('models:updated', { providerId, models });
      return models;
    } catch (err) {
      this._events?.emit('models:error', {
        providerId,
        error: err?.message || 'Failed to discover models.'
      });
      throw err;
    } finally {
      this._events?.emit('models:loading', { providerId, loading: false });
    }
  }

  async sendMessage(text, { includeProjectContext = true } = {}) {
    const trimmed = typeof text === 'string' ? text.trim() : '';
    if (!trimmed) {
      throw new Error('Cannot send an empty message.');
    }
    if (this._generating) {
      throw new Error('TurboAI is already generating a response.');
    }

    const providerId = this._settings.getActiveProvider();
    const provider = this._providers.get(providerId);
    if (!provider) {
      throw new Error(`Provider "${providerId}" is unavailable.`);
    }

    const apiKey = this._settings.getApiKey(providerId);
    const modelId = this._settings.getSelectedModel(providerId);
    const modelInfo = this._providers.getModelInfo(providerId, modelId);

    const userMsg = {
      id: generateId('msg'),
      role: 'user',
      content: trimmed,
      timestamp: Date.now()
    };
    this._messages.push(userMsg);
    this._events?.emit('chat:message', userMsg);

    if (!apiKey) {
      const errMsg = {
        id: generateId('err'),
        role: 'error',
        content: `No API key is configured for ${provider.name}. Open Settings to enter your key.`,
        timestamp: Date.now(),
        isError: true,
        meta: { code: 'missing_api_key', providerId }
      };
      this._messages.push(errMsg);
      this._events?.emit('chat:message', errMsg);
      return errMsg;
    }

    if (!modelId) {
      const errMsg = {
        id: generateId('err'),
        role: 'error',
        content: `No model is selected for ${provider.name}. Open Settings and refresh/select a model.`,
        timestamp: Date.now(),
        isError: true,
        meta: { code: 'missing_model', providerId }
      };
      this._messages.push(errMsg);
      this._events?.emit('chat:message', errMsg);
      return errMsg;
    }

    this._generating = true;
    this._abortController = new AbortController();
    this._events?.emit('chat:loading', { loading: true });

    try {
      const systemPrompt = this.getSystemPrompt({ includeProjectContext });
      const contextMessages = this.getContextMessages();

      const result = await provider.chat({
        apiKey,
        model: modelId,
        messages: contextMessages,
        systemPrompt,
        temperature: this._settings.getTemperature(),
        maxTokens: this._settings.getMaxTokens(),
        modelInfo,
        signal: this._abortController.signal
      });

      const assistantMsg = {
        id: generateId('msg'),
        role: 'assistant',
        content: result.content,
        timestamp: Date.now(),
        meta: {
          providerId,
          providerName: provider.name,
          model: result.model || modelId,
          teacherMode: this._settings.isTeacherMode(),
          usage: result.usage || null
        }
      };

      this._messages.push(assistantMsg);
      this._events?.emit('chat:message', assistantMsg);
      return assistantMsg;
    } catch (err) {
      const aborted = err?.code === 'aborted';
      const errorMsg = {
        id: generateId('err'),
        role: 'error',
        content: aborted
          ? 'Generation stopped.'
          : err?.message || `Failed to get a response from ${provider.name}.`,
        timestamp: Date.now(),
        isError: true,
        meta: {
          code: err?.code || 'unknown_error',
          providerId
        }
      };
      this._messages.push(errorMsg);
      this._events?.emit('chat:message', errorMsg);
      return errorMsg;
    } finally {
      this._generating = false;
      this._abortController = null;
      this._events?.emit('chat:loading', { loading: false });
    }
  }
}
