import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

import { AssistantEngine, buildSystemPrompt } from '../src/core/assistant.js';
import { EventBus } from '../src/core/events.js';
import { SettingsManager } from '../src/core/settings.js';
import {
  REMEMBERED_KEYS_KEY,
  SETTINGS_KEY,
  StorageService
} from '../src/core/storage.js';
import { parseMarkdownBlocks, sanitizeUrl } from '../src/core/utils.js';
import { MCPManager } from '../src/features/mcp.js';
import { ProjectInspector } from '../src/features/project.js';
import { GeminiProvider } from '../src/providers/gemini.js';
import { OpenAIProvider } from '../src/providers/openai.js';
import { OpenRouterProvider } from '../src/providers/openrouter.js';
import { ProviderRegistry } from '../src/providers/provider.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PROD_BUNDLE = path.join(ROOT_DIR, 'build', 'turboai.js');
const DEV_BUNDLE = path.join(ROOT_DIR, 'build', 'turboai.dev.js');
const DEV_MAP = path.join(ROOT_DIR, 'build', 'turboai.dev.js.map');

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  [PASS] ${name}`);
}

function createMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    _rawMap: map
  };
}

function createMockFetch(routes) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url, options });
    for (const route of routes) {
      if (route.match(url, options)) {
        const res = route.respond(url, options);
        const status = res.status || 200;
        const bodyText =
          typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
        return {
          ok: status >= 200 && status < 300,
          status,
          statusText: res.statusText || 'OK',
          text: async () => bodyText
        };
      }
    }
    throw new Error(`Unexpected fetch URL in test: ${url}`);
  };
  return { fn, calls };
}

async function run() {
  console.log('Running TurboAI verification suite...\n');

  // 1. Bundle & artifact verification
  await test('production and development bundles exist with expected sizes', () => {
    assert.ok(fs.existsSync(PROD_BUNDLE), 'build/turboai.js must exist');
    assert.ok(fs.existsSync(DEV_BUNDLE), 'build/turboai.dev.js must exist');
    assert.ok(fs.existsSync(DEV_MAP), 'build/turboai.dev.js.map must exist');

    const prodSize = fs.statSync(PROD_BUNDLE).size;
    const devSize = fs.statSync(DEV_BUNDLE).size;
    assert.ok(prodSize > 1000, 'Production bundle should be non-trivial');
    assert.ok(prodSize < devSize, 'Production bundle should be smaller than dev bundle');
  });

  await test('production bundle contains no Node.js runtime imports/requires or process.env', () => {
    const code = fs.readFileSync(PROD_BUNDLE, 'utf8');
    assert.ok(code.startsWith('// Name: TurboAI'), 'Missing TurboWarp metadata header');
    assert.equal(/\brequire\s*\(/.test(code), false, 'Bundle must not call require()');
    assert.equal(/\bprocess\.env\b/.test(code), false, 'Bundle must not reference process.env');
  });

  // 2. Simulated TurboWarp extension load tests
  await test('production bundle loads cleanly in simulated unsandboxed TurboWarp runtime', async () => {
    const code = fs.readFileSync(PROD_BUNDLE, 'utf8');
    let registeredExtension = null;
    const memStorage = createMemoryStorage();

    const context = {
      console,
      URL,
      AbortController,
      setTimeout,
      clearTimeout,
      localStorage: memStorage,
      fetch: async () => {
        throw new Error('Network disabled in load test');
      },
      Scratch: {
        BlockType: {
          COMMAND: 'command',
          REPORTER: 'reporter',
          BOOLEAN: 'Boolean'
        },
        ArgumentType: {
          STRING: 'string'
        },
        vm: {
          runtime: {
            targets: [
              { isStage: true, isOriginal: true, getName: () => 'Stage', blocks: { _blocks: {} } },
              { isStage: false, isOriginal: true, getName: () => 'Hero', blocks: { _blocks: { a: {} } } }
            ]
          }
        },
        extensions: {
          unsandboxed: true,
          register(ext) {
            registeredExtension = ext;
          }
        }
      }
    };
    context.globalThis = context;

    vm.runInNewContext(code, context, { filename: 'turboai.js' });

    assert.ok(registeredExtension, 'Extension must register via Scratch.extensions.register');
    const info = registeredExtension.getInfo();
    assert.equal(info.id, 'turboai');
    assert.equal(info.name, 'TurboAI');
    const opcodes = info.blocks.filter((b) => typeof b === 'object').map((b) => b.opcode);
    assert.ok(opcodes.includes('openAssistant'));
    assert.ok(opcodes.includes('openSettings'));
    assert.ok(opcodes.includes('askAssistant'));
    assert.ok(opcodes.includes('isTeacherMode'));
    assert.equal(registeredExtension.isTeacherMode(), false);
    assert.equal(registeredExtension.getActiveProvider(), 'openai');
    assert.equal(context.__TURBOAI_DEBUG__, undefined, 'Prod build must not expose debug global');
  });

  await test('production bundle rejects sandboxed TurboWarp runtime', () => {
    const code = fs.readFileSync(PROD_BUNDLE, 'utf8');
    const context = {
      console,
      Scratch: {
        BlockType: {},
        ArgumentType: {},
        extensions: {
          unsandboxed: false,
          register() {}
        }
      }
    };
    context.globalThis = context;

    assert.throws(
      () => vm.runInNewContext(code, context),
      /unsandboxed/i
    );
  });

  // 3. Settings & strict provider isolation unit tests
  await test('SettingsManager enforces defaults, validation, and strict API key isolation', () => {
    const rawStorage = createMemoryStorage();
    // Inject corrupt settings + stale key for rememberApiKey=false
    rawStorage.setItem(
      SETTINGS_KEY,
      JSON.stringify({
        provider: 'invalid_provider',
        temperature: 99,
        maxTokens: 1,
        providers: { openai: { model: 'gpt-4o', rememberApiKey: false } },
        misc: { teacherMode: 'not-a-bool', allowSwearing: true }
      })
    );
    rawStorage.setItem(
      REMEMBERED_KEYS_KEY,
      JSON.stringify({ openai: 'stale-should-be-cleared' })
    );

    const storage = new StorageService(rawStorage);
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });

    assert.equal(settings.getActiveProvider(), 'openai');
    assert.equal(settings.getTemperature(), 2);
    assert.equal(settings.getMaxTokens(), 64);
    assert.equal(settings.isTeacherMode(), false);
    assert.equal(settings.isSwearingAllowed(), true);
    assert.equal(settings.getApiKey('openai'), '', 'Stale key must not load when remember=false');
    assert.equal(rawStorage.getItem(REMEMBERED_KEYS_KEY), null);

    // Session-only key for OpenAI must not bleed into OpenRouter or Gemini
    settings.setApiKey('sk-openai-session', 'openai');
    assert.equal(settings.getApiKeyMode('openai'), 'session');
    assert.equal(rawStorage.getItem(REMEMBERED_KEYS_KEY), null);

    settings.setActiveProvider('openrouter');
    assert.equal(settings.getApiKey(), '', 'Provider switch must never reuse OpenAI key');

    // Remembered key for Gemini saves to unencrypted storage and clears immediately when disabled
    settings.setRememberApiKey(true, 'gemini');
    settings.setApiKey('AIza-gemini-test', 'gemini');
    assert.equal(settings.getApiKeyMode('gemini'), 'remembered');
    assert.ok(rawStorage.getItem(REMEMBERED_KEYS_KEY).includes('AIza-gemini-test'));

    // Reload simulation: session-only OpenAI key disappears, remembered Gemini key returns
    const reloaded = new SettingsManager({ storage: new StorageService(rawStorage), events: new EventBus() });
    assert.equal(reloaded.getApiKey('openai'), '');
    assert.equal(reloaded.getApiKey('gemini'), 'AIza-gemini-test');

    // Turning off Remember removes it from localStorage immediately while keeping session memory
    reloaded.setRememberApiKey(false, 'gemini');
    assert.equal(reloaded.getApiKeyMode('gemini'), 'session');
    assert.equal(rawStorage.getItem(REMEMBERED_KEYS_KEY), null);
  });

  // 4. System instructions, Teacher Mode & Allow Swearing tests
  await test('buildSystemPrompt reflects Teacher Mode, Allow Swearing, and project context', () => {
    const storage = new StorageService(createMemoryStorage());
    const settings = new SettingsManager({ storage, events: new EventBus() });

    const normalSwearingOn = buildSystemPrompt({
      settings,
      projectContext: 'Total sprites: 2'
    });
    assert.ok(normalSwearingOn.includes('Allow Swearing: ON'));
    assert.ok(normalSwearingOn.includes('Interaction Mode: Normal Assistant'));
    assert.ok(normalSwearingOn.includes('Total sprites: 2'));

    settings.setTeacherMode(true);
    settings.setAllowSwearing(false);
    const teacherSwearingOff = buildSystemPrompt({ settings });
    assert.ok(teacherSwearingOff.includes('Allow Swearing: OFF'));
    assert.ok(teacherSwearingOff.includes('Avoid profanity'));
    assert.ok(teacherSwearingOff.includes('TEACHER MODE (STRICTLY READ-ONLY)'));
    assert.ok(teacherSwearingOff.includes('Do NOT directly edit project blocks'));
  });

  // 5. ProjectInspector & MCPManager guardrails
  await test('ProjectInspector reads VM summary safely and blocks mutations in Teacher Mode', () => {
    const inspector = new ProjectInspector({
      getVm: () => ({
        editingTarget: { getName: () => 'Player' },
        runtime: {
          targets: [
            {
              isStage: true,
              isOriginal: true,
              getName: () => 'Stage',
              blocks: { _blocks: {} },
              sprite: { costumes: [{}] },
              variables: { v1: { name: 'score', type: '' } }
            },
            {
              isStage: false,
              isOriginal: true,
              getName: () => 'Player',
              blocks: { _blocks: { b1: {}, b2: {} } },
              sprite: { costumes: [{}, {}] },
              variables: { l1: { name: 'inventory', type: 'list' } }
            }
          ]
        }
      })
    });

    assert.equal(inspector.isAvailable(), true);
    const summary = inspector.getProjectSummary();
    assert.equal(summary.spriteCount, 1);
    assert.equal(summary.activeSprite, 'Player');
    assert.ok(inspector.formatContextForPrompt().includes('vars: [score]'));
    assert.ok(inspector.formatContextForPrompt().includes('lists: [inventory]'));

    const teacherBlock = inspector.assertMutationAllowed({
      teacherMode: true,
      authorized: true,
      action: 'edit blocks'
    });
    assert.equal(teacherBlock.allowed, false);

    const mcp = new MCPManager();
    assert.equal(mcp.isEnabled(), false);
  });

  // 6. Provider discovery, request formatting, and response parsing tests
  await test('OpenAIProvider discovers chat models dynamically and formats reasoning vs standard requests', async () => {
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/models'),
        respond: () => ({
          body: {
            data: [
              { id: 'text-embedding-3-small', owned_by: 'openai' },
              { id: 'gpt-4o-2024-08-06', owned_by: 'openai' },
              { id: 'gpt-4o', owned_by: 'openai' },
              { id: 'o3-mini', owned_by: 'openai' }
            ]
          }
        })
      },
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: (_url, opts) => {
          const payload = JSON.parse(opts.body);
          return {
            body: {
              model: payload.model,
              choices: [{ message: { content: 'Use a repeat loop.' }, finish_reason: 'stop' }]
            }
          };
        }
      }
    ]);

    const provider = new OpenAIProvider({ fetchFn: mock.fn });
    const models = await provider.discoverModels('sk-test');
    const ids = models.map((m) => m.id);
    assert.equal(ids.includes('text-embedding-3-small'), false);
    assert.ok(ids.includes('gpt-4o'));
    assert.ok(ids.includes('o3-mini'));

    const reasoningModel = models.find((m) => m.id === 'o3-mini');
    assert.equal(reasoningModel.supportsTemperature, false);

    const req = provider.buildRequest({
      apiKey: 'sk-test',
      model: 'o3-mini',
      messages: [{ role: 'user', content: 'Hi' }],
      systemPrompt: 'Sys',
      temperature: 0.7,
      maxTokens: 500,
      modelInfo: reasoningModel
    });
    assert.equal(req.body.messages[0].role, 'developer');
    assert.equal(req.body.temperature, undefined);
    assert.equal(req.body.max_completion_tokens, 500);
  });

  await test('OpenRouterProvider discovers models and respects supported_parameters', async () => {
    const mock = createMockFetch([
      {
        match: (url) => url.includes('openrouter.ai/api/v1/models'),
        respond: () => ({
          body: {
            data: [
              {
                id: 'anthropic/claude-3.7-sonnet',
                name: 'Claude 3.7 Sonnet',
                context_length: 200000,
                supported_parameters: ['temperature', 'max_tokens'],
                architecture: { output_modalities: ['text'] }
              },
              {
                id: 'some/image-gen',
                name: 'Image Gen',
                architecture: { output_modalities: ['image'] }
              }
            ]
          }
        })
      }
    ]);

    const provider = new OpenRouterProvider({ fetchFn: mock.fn });
    const models = await provider.discoverModels();
    assert.equal(models.length, 1);
    assert.equal(models[0].id, 'anthropic/claude-3.7-sonnet');
    assert.equal(models[0].recommended, true);
  });

  await test('GeminiProvider discovers generateContent models, builds systemInstruction, and parses output', async () => {
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1beta/models'),
        respond: () => ({
          body: {
            models: [
              {
                name: 'models/embedding-001',
                supportedGenerationMethods: ['embedContent']
              },
              {
                name: 'models/gemini-2.5-flash',
                displayName: 'Gemini 2.5 Flash',
                supportedGenerationMethods: ['generateContent']
              },
              {
                name: 'models/gemini-2.5-pro-preview',
                displayName: 'Gemini 2.5 Pro Preview',
                supportedGenerationMethods: ['generateContent']
              }
            ]
          }
        })
      },
      {
        match: (url) => url.includes(':generateContent'),
        respond: () => ({
          body: {
            candidates: [
              {
                finishReason: 'STOP',
                content: {
                  parts: [{ text: 'Try changing the y-velocity variable.' }]
                }
              }
            ]
          }
        })
      }
    ]);

    const provider = new GeminiProvider({ fetchFn: mock.fn });
    const models = await provider.discoverModels('AIza-test');
    assert.equal(models.length, 2);
    assert.equal(models[0].id, 'gemini-2.5-flash');
    assert.equal(models[0].recommended, true);
    assert.equal(models[1].stability, 'preview');

    const res = await provider.chat({
      apiKey: 'AIza-test',
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Help!' }],
      systemPrompt: 'Teacher mode rules',
      temperature: 0.5,
      maxTokens: 1024
    });
    assert.equal(res.content, 'Try changing the y-velocity variable.');
    assert.equal(mock.calls[1].options.headers['x-goog-api-key'], 'AIza-test');
  });

  // 7. AssistantEngine end-to-end flow + Markdown parser
  await test('AssistantEngine retains conversation history and completes mocked chat round-trip', async () => {
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/models'),
        respond: () => ({ body: { data: [{ id: 'gpt-4o' }] } })
      },
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: () => ({
          body: {
            model: 'gpt-4o',
            choices: [{ message: { content: 'Move 10 steps in a forever loop.' } }]
          }
        })
      }
    ]);

    const registry = new ProviderRegistry([new OpenAIProvider({ fetchFn: mock.fn })]);
    const engine = new AssistantEngine({ settings, providers: registry, events });
    settings.setApiKey('sk-valid', 'openai');
    await engine.discoverModels('openai');

    const reply = await engine.sendMessage('How do I move continuously?');
    assert.equal(reply.role, 'assistant');
    assert.equal(reply.content, 'Move 10 steps in a forever loop.');
    assert.equal(engine.getHistory().length, 2);

    engine.clearHistory();
    assert.equal(engine.getHistory().length, 0);
  });

  await test('parseMarkdownBlocks and sanitizeUrl safely parse fenced code and reject javascript: URLs', () => {
    assert.equal(sanitizeUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeUrl('https://turbowarp.org'), 'https://turbowarp.org/');

    const blocks = parseMarkdownBlocks(
      'Here is a script:\n```scratch\nwhen green flag clicked\nmove (10) steps\n```\nVisit [TurboWarp](https://turbowarp.org) or [Bad](javascript:void(0)).'
    );
    assert.equal(blocks.length, 3);
    assert.equal(blocks[1].type, 'code');
    assert.equal(blocks[1].lang, 'scratch');
    assert.ok(blocks[1].code.includes('move (10) steps'));
    const linkTokens = blocks[2].tokens.filter((t) => t.type === 'link');
    assert.equal(linkTokens.length, 1);
    assert.equal(linkTokens[0].href, 'https://turbowarp.org/');
  });

  console.log(`\nAll ${passed} verification tests passed.`);
}

run().catch((err) => {
  console.error('\nVerification failed:', err);
  process.exit(1);
});
