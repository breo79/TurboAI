import { SCRATCH_PROGRAMMING_GUIDE } from '../features/scratch-knowledge.js';
import { generateId, nowMs } from './utils.js';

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
    'Interaction Mode: Normal Assistant (Workspace Tools Enabled)',
    '- Help the user brainstorm, design, explain, debug, and build Scratch/TurboWarp projects.',
    '- When the user asks you to create, inspect, edit, connect, or delete blocks in the project, use the workspace tools (discover_blocks, inspect_workspace, inspect_script, inspect_block, create_block, set_block_field, set_block_input, connect_blocks, delete_block) instead of guessing opcodes or giving only pseudocode.',
    '- Always inspect or discover block schemas first if unsure, build the requested block hierarchy accurately, and verify the finished script with inspect_script.',
    '- If a deletion request is ambiguous or could affect multiple scripts, ask the user for clarification before deleting.',
    '- Never claim a block edit or connection succeeded unless the tool call returned ok: true.'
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
    '- STRICT RESTRICTIONS: Do NOT directly edit project blocks, do NOT create, delete, or modify sprites or costumes, do NOT automatically rewrite project code, and do NOT execute project-changing actions on the user\'s behalf. Read-only inspection (discover_blocks, inspect_workspace, inspect_script, inspect_block), explanation, and example snippets are allowed.'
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
    SCRATCH_PROGRAMMING_GUIDE,
    buildProjectContextInstructions(projectContext),
    buildProviderCompatibilityInstructions({ provider, modelInfo })
  ].filter(Boolean);

  return sections.join('\n\n');
}

function roundMs(delta) {
  return Number.isFinite(delta) && delta >= 0 ? Math.round(delta * 100) / 100 : null;
}

/**
 * Compute stage-by-stage timing metrics for latency diagnostics.
 */
export function summarizeTimings(t = {}) {
  const prepareMs = t.preparedAt != null && t.submittedAt != null ? roundMs(t.preparedAt - t.submittedAt) : null;
  const ttfbMs = t.firstByteAt != null && t.networkStartAt != null ? roundMs(t.firstByteAt - t.networkStartAt) : null;
  const ttftMs = t.firstTextAt != null && t.submittedAt != null ? roundMs(t.firstTextAt - t.submittedAt) : null;
  const streamMs =
    t.completedAt != null && t.firstTextAt != null ? roundMs(t.completedAt - t.firstTextAt) : null;
  const totalMs = t.completedAt != null && t.submittedAt != null ? roundMs(t.completedAt - t.submittedAt) : null;
  const renderMs =
    t.renderedAt != null && t.completedAt != null ? roundMs(t.renderedAt - t.completedAt) : null;

  return {
    prepareMs,
    ttfbMs,
    ttftMs,
    streamMs,
    totalMs,
    renderMs
  };
}

const MAX_TOOL_ROUNDS = 8;

function isUnsupportedToolsError(err) {
  const msg = String(err?.message || '').toLowerCase();
  return (
    err?.status === 400 &&
    (msg.includes('tool') || msg.includes('function')) &&
    (msg.includes('not support') || msg.includes('unsupported') || msg.includes('not enabled'))
  );
}

/**
 * Coordinates conversation history, system prompt composition, model discovery,
 * workspace tool execution loops, and streaming chat requests across providers.
 */
export class AssistantEngine {
  constructor({ settings, providers, events, projectInspector = null, toolRegistry = null } = {}) {
    this._settings = settings;
    this._providers = providers;
    this._events = events;
    this._projectInspector = projectInspector;
    this._toolRegistry = toolRegistry;
    this._messages = [];
    this._abortController = null;
    this._generating = false;
    this._activeRunId = 0;
    this._lastTimings = null;
    this._rawTimingsByMessageId = new Map();
  }

  getHistory() {
    return [...this._messages];
  }

  getLastTimings() {
    return this._lastTimings ? { ...this._lastTimings } : null;
  }

  recordRenderComplete(messageId) {
    const raw = this._rawTimingsByMessageId.get(messageId);
    if (!raw) return null;
    raw.renderedAt = nowMs();
    const summary = summarizeTimings(raw);
    this._lastTimings = summary;

    const target = this._messages.find((m) => m.id === messageId);
    if (target?.meta) {
      target.meta.timings = summary;
    }

    if (typeof __TURBOAI_DEV__ !== 'undefined' && __TURBOAI_DEV__) {
      console.debug('[TurboAI timings]', summary);
    }
    return summary;
  }

  clearHistory() {
    this._activeRunId += 1;
    if (this._abortController) {
      this._abortController.abort();
      this._abortController = null;
    }
    this._generating = false;
    this._messages = [];
    this._rawTimingsByMessageId.clear();
    this._events?.emit('chat:loading', { loading: false });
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
      (msg) =>
        (msg.role === 'user' || (msg.role === 'assistant' && msg.content)) &&
        !msg.isError &&
        msg.status !== 'streaming'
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

  async sendMessage(
    text,
    { includeProjectContext = true, stream = true, submittedAt = nowMs() } = {}
  ) {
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

    const runId = ++this._activeRunId;
    const timings = {
      submittedAt,
      preparedAt: null,
      networkStartAt: null,
      firstByteAt: null,
      firstTextAt: null,
      completedAt: null,
      renderedAt: null
    };

    const assistantMsg = {
      id: generateId('msg'),
      role: 'assistant',
      content: '',
      status: 'streaming',
      timestamp: Date.now(),
      meta: {
        providerId,
        providerName: provider.name,
        model: modelId,
        teacherMode: this._settings.isTeacherMode(),
        usage: null,
        stopped: false,
        interrupted: false,
        timings: null,
        toolRuns: []
      }
    };

    this._rawTimingsByMessageId.set(assistantMsg.id, timings);
    this._messages.push(assistantMsg);
    this._generating = true;
    this._abortController = new AbortController();

    this._events?.emit('chat:message', assistantMsg);
    this._events?.emit('chat:loading', { loading: true, messageId: assistantMsg.id });

    try {
      const turnMessages = this.getContextMessages();
      const systemPrompt = this.getSystemPrompt({ includeProjectContext });
      let activeTools = this._toolRegistry ? this._toolRegistry.getToolsForAssistant() : null;
      if (Array.isArray(activeTools) && activeTools.length === 0) {
        activeTools = null;
      }
      timings.preparedAt = nowMs();

      const executeModelTurn = async (messagesForTurn, toolsForTurn) => {
        const requestParams = {
          apiKey,
          model: modelId,
          messages: messagesForTurn,
          systemPrompt,
          temperature: this._settings.getTemperature(),
          maxTokens: this._settings.getMaxTokens(),
          modelInfo,
          tools: toolsForTurn,
          signal: this._abortController.signal
        };

        if (!stream) {
          if (timings.networkStartAt === null) timings.networkStartAt = nowMs();
          return provider.chat(requestParams);
        }

        return provider.chatStream({
          ...requestParams,
          onNetworkStart: () => {
            if (runId !== this._activeRunId) return;
            if (timings.networkStartAt === null) {
              timings.networkStartAt = nowMs();
            }
          },
          onFirstByte: () => {
            if (runId !== this._activeRunId) return;
            if (timings.firstByteAt === null) {
              timings.firstByteAt = nowMs();
            }
          },
          onThinking: () => {
            if (runId !== this._activeRunId) return;
            this._events?.emit('chat:stream-status', {
              id: assistantMsg.id,
              phase: 'thinking'
            });
          },
          onDelta: (delta) => {
            if (runId !== this._activeRunId) return;
            if (timings.firstTextAt === null && delta) {
              timings.firstTextAt = nowMs();
            }
            assistantMsg.content += delta;
            this._events?.emit('chat:stream-delta', {
              id: assistantMsg.id,
              delta,
              content: assistantMsg.content
            });
          }
        });
      };

      let result = null;
      let round = 0;

      while (round < MAX_TOOL_ROUNDS) {
        round += 1;
        try {
          result = await executeModelTurn(turnMessages, activeTools);
        } catch (turnErr) {
          if (activeTools && isUnsupportedToolsError(turnErr)) {
            activeTools = null;
            result = await executeModelTurn(turnMessages, null);
          } else {
            throw turnErr;
          }
        }

        if (runId !== this._activeRunId) {
          return assistantMsg;
        }

        const toolCalls = Array.isArray(result?.toolCalls) ? result.toolCalls : [];
        if (toolCalls.length === 0 || !this._toolRegistry) {
          break;
        }

        // Preserve any text streamed before tool calls and append tool-call turn
        const roundContent = result.content || '';
        if (!stream && roundContent) {
          assistantMsg.content += roundContent;
        }

        turnMessages.push({
          role: 'assistant',
          content: roundContent,
          toolCalls
        });

        for (const tc of toolCalls) {
          if (this._abortController.signal.aborted || runId !== this._activeRunId) {
            const abortErr = new Error('Request was cancelled.');
            abortErr.code = 'aborted';
            throw abortErr;
          }

          this._events?.emit('chat:stream-status', {
            id: assistantMsg.id,
            phase: 'tools',
            toolName: tc.name
          });

          const toolResult = await this._toolRegistry.executeTool(tc.name, tc.arguments || {});
          assistantMsg.meta.toolRuns.push({
            name: tc.name,
            ok: Boolean(toolResult?.ok),
            blockedByTeacherMode: Boolean(toolResult?.blockedByTeacherMode)
          });
          this._events?.emit('chat:tool-event', {
            messageId: assistantMsg.id,
            toolName: tc.name,
            result: toolResult
          });

          turnMessages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: JSON.stringify(toolResult)
          });
        }

        if (assistantMsg.content && !assistantMsg.content.endsWith('\n')) {
          assistantMsg.content += '\n\n';
          if (stream) {
            this._events?.emit('chat:stream-delta', {
              id: assistantMsg.id,
              delta: '\n\n',
              content: assistantMsg.content
            });
          }
        }
      }

      if (!stream && result?.content && !assistantMsg.content) {
        timings.firstByteAt = nowMs();
        timings.firstTextAt = timings.firstByteAt;
        assistantMsg.content = result.content;
      } else if (!stream && result?.content && assistantMsg.meta.toolRuns.length > 0 && !assistantMsg.content.endsWith(result.content)) {
        assistantMsg.content += result.content;
      }

      timings.completedAt = nowMs();
      assistantMsg.status = 'complete';
      assistantMsg.meta.model = result?.model || modelId;
      assistantMsg.meta.usage = result?.usage || null;
      assistantMsg.meta.timings = summarizeTimings(timings);
      this._lastTimings = assistantMsg.meta.timings;

      this._events?.emit('chat:stream-end', {
        message: assistantMsg,
        stopped: false
      });
      return assistantMsg;
    } catch (err) {
      if (runId !== this._activeRunId) {
        return assistantMsg;
      }

      timings.completedAt = nowMs();
      const aborted = err?.code === 'aborted';

      if (aborted && assistantMsg.content.length > 0) {
        assistantMsg.status = 'stopped';
        assistantMsg.meta.stopped = true;
        assistantMsg.meta.timings = summarizeTimings(timings);
        this._lastTimings = assistantMsg.meta.timings;
        this._events?.emit('chat:stream-end', {
          message: assistantMsg,
          stopped: true
        });
        return assistantMsg;
      }

      if (!aborted && assistantMsg.content.length > 0) {
        assistantMsg.status = 'error';
        assistantMsg.meta.interrupted = true;
        assistantMsg.meta.timings = summarizeTimings(timings);
        this._lastTimings = assistantMsg.meta.timings;
        this._events?.emit('chat:stream-end', {
          message: assistantMsg,
          interrupted: true
        });
      } else {
        const idx = this._messages.indexOf(assistantMsg);
        if (idx !== -1) {
          this._messages.splice(idx, 1);
        }
        this._rawTimingsByMessageId.delete(assistantMsg.id);
        this._events?.emit('chat:message-removed', { id: assistantMsg.id });
      }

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
      if (runId === this._activeRunId) {
        this._generating = false;
        this._abortController = null;
        this._events?.emit('chat:loading', { loading: false });
      }
    }
  }
}
