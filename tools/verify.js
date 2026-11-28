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
import { ScratchKnowledge, VERIFIED_SCRATCH_BLOCKS } from '../src/features/scratch-knowledge.js';
import {
  ScratchblocksRenderer,
  computeResponsiveSvgSize,
  isScratchblocksLanguage,
  sanitizeScratchblocksSvg
} from '../src/features/scratchblocks.js';
import { ScriptPlanner } from '../src/features/script-planner.js';
import { ScriptRepairer } from '../src/features/script-repair.js';
import { ScriptVerifier } from '../src/features/script-verifier.js';
import { WorkspaceToolRegistry } from '../src/features/tools.js';
import { WorkspaceController } from '../src/features/workspace.js';
import { GeminiProvider } from '../src/providers/gemini.js';
import { OpenAIProvider } from '../src/providers/openai.js';
import { OpenRouterProvider } from '../src/providers/openrouter.js';
import { ProviderRegistry } from '../src/providers/provider.js';
import { ChatView } from '../src/ui/chat.js';
import { renderMarkdown } from '../src/ui/components.js';
import { attachKeyboardIsolation } from '../src/ui/interface.js';
import initScratchblocks from 'scratchblocks/index.js';
import {
  PANEL_DEFAULT_WIDTH,
  PANEL_MIN_HEIGHT,
  PANEL_MIN_WIDTH,
  applyDragDelta,
  applyResizeDelta,
  clampPanelRect,
  getDefaultPanelRect,
  sanitizePanelGeometry
} from '../src/ui/window.js';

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

function createMockVmTarget(name, isStage = false) {
  const _blocks = {};
  const _scripts = [];

  const blocks = {
    _blocks,
    _scripts,
    createBlock(b) {
      _blocks[b.id] = b;
      if (b.topLevel && !_scripts.includes(b.id)) {
        _scripts.push(b.id);
      }
    },
    changeBlock({ id, element, name: fieldName, value }) {
      const b = _blocks[id];
      if (!b || element !== 'field' || !b.fields[fieldName]) return;
      b.fields[fieldName].value = value;
    },
    moveBlock({ id, oldParent, oldInput, newParent, newInput, newCoordinate }) {
      const b = _blocks[id];
      if (!b) return;
      if (newCoordinate) {
        b.x = newCoordinate.x;
        b.y = newCoordinate.y;
      }
      if (oldParent && _blocks[oldParent]) {
        const p = _blocks[oldParent];
        if (oldInput && p.inputs[oldInput]?.block === id) {
          p.inputs[oldInput].block = p.inputs[oldInput].shadow || null;
        } else if (p.next === id) {
          p.next = null;
        }
        b.parent = null;
      }
      if (!newParent) {
        b.topLevel = true;
        b.parent = null;
        if (!_scripts.includes(id)) _scripts.push(id);
      } else {
        b.topLevel = false;
        const idx = _scripts.indexOf(id);
        if (idx !== -1) _scripts.splice(idx, 1);
        b.parent = newParent;
        if (newInput) {
          if (!_blocks[newParent].inputs[newInput]) {
            _blocks[newParent].inputs[newInput] = { name: newInput, block: null, shadow: null };
          }
          _blocks[newParent].inputs[newInput].block = id;
        } else {
          _blocks[newParent].next = id;
        }
      }
    },
    deleteBlock(id) {
      const b = _blocks[id];
      if (!b) return;
      if (b.next) blocks.deleteBlock(b.next);
      for (const inp of Object.values(b.inputs || {})) {
        if (inp.block) blocks.deleteBlock(inp.block);
        if (inp.shadow && inp.shadow !== inp.block) blocks.deleteBlock(inp.shadow);
      }
      const idx = _scripts.indexOf(id);
      if (idx !== -1) _scripts.splice(idx, 1);
      delete _blocks[id];
    },
    resetCache() {}
  };

  return {
    isStage,
    isOriginal: true,
    getName: () => name,
    blocks,
    sprite: { name, costumes: [{}] },
    variables: {}
  };
}

/**
 * Simulates both Blockly's ScratchBlocks Workspace + VM target synchronization
 * for verifying dual-backend workspace discovery, creation, editing & deletion.
 */
function createMockScratchEnvironment() {
  const stage = createMockVmTarget('Stage', true);
  const sprite1 = createMockVmTarget('Sprite1', false);
  const vm = {
    editingTarget: sprite1,
    runtime: {
      targets: [stage, sprite1],
      _blockInfo: [
        {
          id: 'customExt',
          name: 'Custom Ext',
          blocks: [
            {
              info: {
                opcode: 'ping',
                blockType: 'command',
                text: 'ping [HOST]',
                arguments: { HOST: { type: 'string', defaultValue: 'localhost' } }
              }
            }
          ]
        }
      ],
      emitProjectChanged() {}
    },
    emitWorkspaceUpdate() {}
  };

  const blockDB = new Map();
  let nextSeq = 1;

  function buildConn(sourceBlock, kind, check = null, inputName = null) {
    const conn = {
      sourceBlock_: sourceBlock,
      kind,
      type: kind === 'next' || kind === 'statement' ? 3 : kind === 'prev' ? 4 : kind === 'value' ? 1 : 2,
      check_: check,
      inputName,
      targetConnection: null,
      getSourceBlock: () => sourceBlock,
      targetBlock: () => (conn.targetConnection ? conn.targetConnection.sourceBlock_ : null),
      canConnectWithReason_(other) {
        if (!other) return 1;
        if (other.sourceBlock_ === sourceBlock) return 2;
        if ((kind === 'next' || kind === 'statement') && other.kind !== 'prev') return 3;
        if (kind === 'value' && other.kind !== 'output') return 3;
        if (kind === 'prev' && other.kind !== 'next' && other.kind !== 'statement') return 3;
        if (kind === 'output' && other.kind !== 'value') return 3;
        return 0;
      },
      disconnect() {
        const other = conn.targetConnection;
        if (!other) return;
        conn.targetConnection = null;
        other.targetConnection = null;
        syncAllToVm();
      },
      connect(other) {
        if (conn.targetConnection && conn.targetConnection !== other) {
          const prevBlock = conn.targetConnection.sourceBlock_;
          conn.targetConnection.targetConnection = null;
          if (prevBlock && prevBlock.isShadow()) {
            prevBlock.dispose(false);
          }
        }
        if (other.targetConnection && other.targetConnection !== conn) {
          other.targetConnection.targetConnection = null;
        }
        conn.targetConnection = other;
        other.targetConnection = conn;
        syncAllToVm();
      }
    };
    return conn;
  }

  function createBlocklyBlock(opcode, id = `blk_${nextSeq++}`, isShadow = false) {
    const block = {
      id,
      type: opcode,
      _shadow: isShadow,
      _x: 0,
      _y: 0,
      previousConnection: null,
      nextConnection: null,
      outputConnection: null,
      inputList: [],
      isShadow: () => block._shadow,
      setShadow(flag) {
        block._shadow = Boolean(flag);
      },
      initSvg() {},
      render() {},
      moveBy(dx, dy) {
        block._x += dx;
        block._y += dy;
        syncAllToVm();
      },
      getRelativeToSurfaceXY: () => ({ x: block._x, y: block._y }),
      getParent: () => {
        if (block.previousConnection?.targetConnection) {
          return block.previousConnection.targetConnection.sourceBlock_;
        }
        if (block.outputConnection?.targetConnection) {
          return block.outputConnection.targetConnection.sourceBlock_;
        }
        return null;
      },
      getNextBlock: () => block.nextConnection?.targetBlock() || null,
      getInput: (name) => block.inputList.find((i) => i.name === name) || null,
      getField: (name) => {
        for (const inp of block.inputList) {
          const f = inp.fieldRow.find((item) => item.name === name);
          if (f) return f;
        }
        return null;
      },
      setFieldValue(val, name) {
        const f = block.getField(name);
        if (f) {
          f.value_ = String(val);
          syncAllToVm();
        }
      },
      unplug(healStack = false) {
        const parentConn = block.previousConnection?.targetConnection || block.outputConnection?.targetConnection;
        const nextBlock = block.getNextBlock();
        if (parentConn) {
          parentConn.targetConnection = null;
          if (block.previousConnection) block.previousConnection.targetConnection = null;
          if (block.outputConnection) block.outputConnection.targetConnection = null;
        }
        if (healStack && parentConn && nextBlock?.previousConnection) {
          if (block.nextConnection) block.nextConnection.targetConnection = null;
          parentConn.connect(nextBlock.previousConnection);
        }
        syncAllToVm();
      },
      dispose(healStack = false) {
        const nextBlock = block.getNextBlock();
        block.unplug(healStack);
        if (!healStack && nextBlock) {
          nextBlock.dispose(false);
        }
        for (const inp of block.inputList) {
          const child = inp.connection?.targetBlock();
          if (child) {
            if (!healStack || child.isShadow()) {
              child.dispose(false);
            } else {
              child.unplug(false);
            }
          }
        }
        blockDB.delete(block.id);
        syncAllToVm();
      }
    };

    const addFieldRow = (name, defaultValue = '') => {
      block.inputList.push({
        name: undefined,
        type: 5,
        fieldRow: [{ name, value_: String(defaultValue), getValue() { return this.value_; } }]
      });
    };

    const def = VERIFIED_SCRATCH_BLOCKS[opcode];
    if (def) {
      if (def.hasPrevious) block.previousConnection = buildConn(block, 'prev');
      if (def.hasNext) block.nextConnection = buildConn(block, 'next');
      if (def.hasOutput) block.outputConnection = buildConn(block, 'output', def.outputType ? [def.outputType] : null);
      for (const [fName, fMeta] of Object.entries(def.fields || {})) {
        addFieldRow(fName, fMeta?.defaultValue ?? '');
      }
      for (const inpDef of def.inputs || []) {
        if (inpDef.type === 'statement') {
          block.inputList.push({
            name: inpDef.name,
            type: 3,
            fieldRow: [],
            connection: buildConn(block, 'statement', null, inpDef.name)
          });
        } else {
          block.inputList.push({
            name: inpDef.name,
            type: 1,
            fieldRow: [],
            connection: buildConn(block, 'value', inpDef.type === 'boolean' ? ['Boolean'] : null, inpDef.name)
          });
        }
      }
    }

    return block;
  }

  function syncBlockToVm(b) {
    const parent = b.getParent();
    const next = b.getNextBlock();
    const fields = {};
    const inputs = {};
    for (const inp of b.inputList) {
      for (const f of inp.fieldRow || []) {
        if (f?.name) fields[f.name] = { name: f.name, value: f.value_ };
      }
      if (inp.name && inp.connection) {
        const target = inp.connection.targetBlock();
        inputs[inp.name] = {
          name: inp.name,
          block: target ? target.id : null,
          shadow: target?.isShadow() ? target.id : null
        };
      }
    }
    vm.editingTarget.blocks.createBlock({
      id: b.id,
      opcode: b.type,
      fields,
      inputs,
      next: next ? next.id : null,
      parent: parent ? parent.id : null,
      topLevel: !parent,
      shadow: b.isShadow(),
      x: !parent ? b._x : undefined,
      y: !parent ? b._y : undefined
    });
  }

  function syncAllToVm() {
    const blocks = vm.editingTarget.blocks;
    for (const key of Object.keys(blocks._blocks)) delete blocks._blocks[key];
    blocks._scripts.length = 0;
    for (const b of blockDB.values()) {
      syncBlockToVm(b);
    }
  }

  // Flyout prototype blocks for runtime discovery test
  const flyoutTurnLeft = createBlocklyBlock('motion_turnleft', 'flyout_turnleft', false);
  const flyoutShadow = createBlocklyBlock('math_number', 'flyout_shadow_num', true);
  flyoutTurnLeft.getInput('DEGREES').connection.targetConnection = flyoutShadow.outputConnection;
  flyoutShadow.outputConnection.targetConnection = flyoutTurnLeft.getInput('DEGREES').connection;

  const flyoutFlag = createBlocklyBlock('event_whenflagclicked', 'flyout_flag', false);
  const flyoutForever = createBlocklyBlock('control_forever', 'flyout_forever', false);
  const flyoutIf = createBlocklyBlock('control_if', 'flyout_if', false);

  const flyoutWorkspace = {
    getTopBlocks: () => [flyoutFlag, flyoutForever, flyoutIf, flyoutTurnLeft]
  };

  const workspace = {
    newBlock(opcode) {
      const b = createBlocklyBlock(opcode);
      blockDB.set(b.id, b);
      syncAllToVm();
      return b;
    },
    getBlockById: (id) => blockDB.get(id) || null,
    getTopBlocks: () => [...blockDB.values()].filter((b) => !b.getParent()),
    getAllBlocks: () => [...blockDB.values()],
    getFlyout: () => ({ getWorkspace: () => flyoutWorkspace })
  };

  const registeredBlocks = {};
  for (const op of Object.keys(VERIFIED_SCRATCH_BLOCKS)) {
    registeredBlocks[op] = {};
  }

  const ScratchBlocks = {
    Blocks: registeredBlocks,
    Events: {
      setGroup() {},
      fireNow_() {}
    },
    getMainWorkspace: () => workspace
  };

  return { vm, stage, sprite1, ScratchBlocks, workspace };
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

function createSSEStream(chunks, { delayMs = 0, throwAfterIndex = -1 } = {}) {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream({
    async pull(controller) {
      if (throwAfterIndex >= 0 && index === throwAfterIndex) {
        controller.error(new Error('Simulated stream connection drop'));
        return;
      }
      if (index >= chunks.length) {
        controller.close();
        return;
      }
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
      controller.enqueue(encoder.encode(chunks[index]));
      index += 1;
    }
  });
}

function createMockFetch(routes) {
  const calls = [];
  const fn = async (url, options = {}) => {
    calls.push({ url, options });
    for (const route of routes) {
      if (route.match(url, options)) {
        const res = await route.respond(url, options);
        const status = res.status || 200;
        if (res.stream) {
          return {
            ok: status >= 200 && status < 300,
            status,
            statusText: res.statusText || 'OK',
            body: res.stream,
            text: async () => ''
          };
        }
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

  // 8. Milestone 2 — Live SSE Streaming across all 3 providers
  await test('OpenAIProvider streams split SSE chunks and terminates cleanly at [DONE]', async () => {
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: (_url, opts) => {
          const payload = JSON.parse(opts.body);
          assert.equal(payload.stream, true);
          return {
            stream: createSSEStream([
              'data: {"model":"gpt-4o","choices":[{"delta":{"content":"Use "}}]}\n\n',
              'data: {"choices":[{"delta":{"con',
              'tent":"a forever"}}]}\n\n',
              'data: {"choices":[{"delta":{"content":" loop."},"finish_reason":"stop"}]}\n\n',
              'data: [DONE]\n\n'
            ])
          };
        }
      }
    ]);

    const provider = new OpenAIProvider({ fetchFn: mock.fn });
    const deltas = [];
    const result = await provider.chatStream({
      apiKey: 'sk-test',
      model: 'gpt-4o',
      messages: [{ role: 'user', content: 'Hi' }],
      onDelta: (d) => deltas.push(d)
    });

    assert.deepEqual(deltas, ['Use ', 'a forever', ' loop.']);
    assert.equal(result.content, 'Use a forever loop.');
    assert.equal(result.model, 'gpt-4o');
  });

  await test('OpenRouterProvider ignores SSE keep-alive comments and handles mid-stream errors', async () => {
    const okMock = createMockFetch([
      {
        match: (url) => url.includes('openrouter.ai/api/v1/chat/completions'),
        respond: () => ({
          stream: createSSEStream([
            ': OPENROUTER PROCESSING\n\n',
            'data: {"model":"anthropic/claude-3.7-sonnet","choices":[{"delta":{"content":"Hello"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":" Scratcher!"}}]}\n\n',
            'data: [DONE]\n\n'
          ])
        })
      }
    ]);

    const provider = new OpenRouterProvider({ fetchFn: okMock.fn });
    const deltas = [];
    const res = await provider.chatStream({
      apiKey: 'sk-or-test',
      model: 'anthropic/claude-3.7-sonnet',
      messages: [{ role: 'user', content: 'Hi' }],
      onDelta: (d) => deltas.push(d)
    });
    assert.deepEqual(deltas, ['Hello', ' Scratcher!']);
    assert.equal(res.content, 'Hello Scratcher!');

    const errMock = createMockFetch([
      {
        match: (url) => url.includes('openrouter.ai/api/v1/chat/completions'),
        respond: () => ({
          stream: createSSEStream([
            'data: {"error":{"code":429,"message":"Rate limited mid-stream"}}\n\n'
          ])
        })
      }
    ]);
    const errProvider = new OpenRouterProvider({ fetchFn: errMock.fn });
    await assert.rejects(
      () =>
        errProvider.chatStream({
          apiKey: 'sk-or-test',
          model: 'anthropic/claude-3.7-sonnet',
          messages: [{ role: 'user', content: 'Hi' }]
        }),
      /Rate limited mid-stream/
    );
  });

  await test('GeminiProvider streams :streamGenerateContent?alt=sse, handles thinking parts, and captures usage', async () => {
    const mock = createMockFetch([
      {
        match: (url) => url.includes(':streamGenerateContent?alt=sse'),
        respond: () => ({
          stream: createSSEStream([
            'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"secret reasoning"}]}}]}\n\n',
            'data: {"candidates":[{"content":{"parts":[{"text":"Step 1: "}]}}]}\n\n',
            'data: {"candidates":[{"content":{"parts":[{"text":"Add a move block."}]},"finishReason":"STOP"}],"usageMetadata":{"totalTokenCount":42}}\n\n'
          ])
        })
      }
    ]);

    const provider = new GeminiProvider({ fetchFn: mock.fn });
    let sawThinking = false;
    const deltas = [];
    const res = await provider.chatStream({
      apiKey: 'AIza-test',
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'Move?' }],
      onThinking: () => {
        sawThinking = true;
      },
      onDelta: (d) => deltas.push(d)
    });

    assert.equal(sawThinking, true);
    assert.deepEqual(deltas, ['Step 1: ', 'Add a move block.']);
    assert.equal(res.content, 'Step 1: Add a move block.');
    assert.equal(res.usage.totalTokenCount, 42);
    assert.equal(res.content.includes('secret reasoning'), false);
  });

  // 9. AssistantEngine streaming lifecycle, cancellation, errors & rapid messages
  await test('AssistantEngine preserves partial text on Stop, records timings, and rejects concurrent sends', async () => {
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    settings.setApiKey('sk-valid', 'openai');
    settings.setSelectedModel('gpt-4o', 'openai');

    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: (_url, opts) => {
          const encoder = new TextEncoder();
          let step = 0;
          return {
            stream: new ReadableStream({
              async pull(controller) {
                if (opts.signal?.aborted) {
                  controller.close();
                  return;
                }
                if (step === 0) {
                  controller.enqueue(
                    encoder.encode('data: {"choices":[{"delta":{"content":"Partial answer"}}]}\n\n')
                  );
                  step += 1;
                } else {
                  await new Promise((resolve) => setTimeout(resolve, 60));
                  if (!opts.signal?.aborted) {
                    controller.enqueue(
                      encoder.encode('data: {"choices":[{"delta":{"content":" more text"}}]}\n\n')
                    );
                  }
                  controller.close();
                }
              }
            })
          };
        }
      }
    ]);

    const registry = new ProviderRegistry([new OpenAIProvider({ fetchFn: mock.fn })]);
    const engine = new AssistantEngine({ settings, providers: registry, events });

    const seenDeltas = [];
    events.on('chat:stream-delta', ({ delta }) => seenDeltas.push(delta));

    const sendPromise = engine.sendMessage('Test abort');
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(engine.isGenerating(), true);
    await assert.rejects(() => engine.sendMessage('Too fast'), /already generating/i);

    engine.abort();
    const stoppedMsg = await sendPromise;

    assert.equal(engine.isGenerating(), false);
    assert.equal(stoppedMsg.role, 'assistant');
    assert.equal(stoppedMsg.status, 'stopped');
    assert.equal(stoppedMsg.meta.stopped, true);
    assert.equal(stoppedMsg.content, 'Partial answer');
    assert.deepEqual(seenDeltas, ['Partial answer']);
    assert.ok(engine.getLastTimings().totalMs >= 0);
  });

  await test('AssistantEngine handles empty streams, mid-stream connection drops, and 100-chunk responses', async () => {
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    settings.setApiKey('sk-valid', 'openai');
    settings.setSelectedModel('gpt-4o', 'openai');

    let mode = 'empty';
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: () => {
          if (mode === 'empty') {
            return { stream: createSSEStream(['data: [DONE]\n\n']) };
          }
          if (mode === 'drop') {
            return {
              stream: createSSEStream(
                [
                  'data: {"choices":[{"delta":{"content":"Before drop"}}]}\n\n',
                  'data: {"choices":[{"delta":{"content":"!"}}]}\n\n'
                ],
                { throwAfterIndex: 1 }
              )
            };
          }
          const manyChunks = Array.from({ length: 100 }, (_, i) =>
            `data: {"choices":[{"delta":{"content":"${i} "}}]}\n\n`
          );
          manyChunks.push('data: [DONE]\n\n');
          return { stream: createSSEStream(manyChunks) };
        }
      }
    ]);

    const registry = new ProviderRegistry([new OpenAIProvider({ fetchFn: mock.fn })]);
    const engine = new AssistantEngine({ settings, providers: registry, events });

    // Empty stream -> clean error message, placeholder removed
    const emptyRes = await engine.sendMessage('Empty?');
    assert.equal(emptyRes.role, 'error');
    assert.equal(emptyRes.meta.code, 'empty_response');

    // Mid-stream drop -> preserves partial text AND appends error
    mode = 'drop';
    const dropRes = await engine.sendMessage('Drop?');
    assert.equal(dropRes.role, 'error');
    const historyAfterDrop = engine.getHistory();
    const partial = historyAfterDrop.find(
      (m) => m.role === 'assistant' && m.content === 'Before drop'
    );
    assert.ok(partial, 'Partial text before connection drop must be preserved');
    assert.equal(partial.meta.interrupted, true);

    // 100-chunk long response + Teacher Mode read-only regression check
    mode = 'long';
    settings.setTeacherMode(true);
    const longRes = await engine.sendMessage('Long?');
    assert.equal(longRes.role, 'assistant');
    assert.equal(longRes.status, 'complete');
    assert.equal(longRes.meta.teacherMode, true);
    assert.equal(longRes.content.trim().split(' ').length, 100);
    assert.ok(engine.getSystemPrompt().includes('TEACHER MODE (STRICTLY READ-ONLY)'));
  });

  // 10. Window drag, resize, clamping & persistence tests
  await test('Window geometry helpers handle drag, multi-edge resize, viewport clamping, and corrupt persistence', () => {
    const vp = { width: 1280, height: 800 };
    const def = getDefaultPanelRect(vp);
    assert.equal(def.width, PANEL_DEFAULT_WIDTH);
    assert.ok(def.x + def.width <= vp.width);

    // Corrupt storage falls back to default
    const fallback = sanitizePanelGeometry({ x: 'bad', y: null }, vp);
    assert.deepEqual(fallback, def);

    // Drag clamps inside viewport boundaries
    const draggedRight = applyDragDelta(def, 5000, 5000, vp);
    assert.ok(draggedRight.x + draggedRight.width <= vp.width);
    assert.ok(draggedRight.y + draggedRight.height <= vp.height);
    const draggedTopLeft = applyDragDelta(def, -5000, -5000, vp);
    assert.ok(draggedTopLeft.x >= 0);
    assert.ok(draggedTopLeft.y >= 0);

    // Left resize preserves right edge and respects min width
    const resizedLeft = applyResizeDelta(def, 'left', -80, 0, vp);
    assert.equal(resizedLeft.x + resizedLeft.width, def.x + def.width);
    assert.equal(resizedLeft.width, def.width + 80);

    const shrunkMin = applyResizeDelta(def, 'bottom-right', -999, -999, vp);
    assert.equal(shrunkMin.width, PANEL_MIN_WIDTH);
    assert.equal(shrunkMin.height, PANEL_MIN_HEIGHT);

    // Small viewport keeps window accessible
    const tinyVp = { width: 300, height: 320 };
    const clampedTiny = clampPanelRect(def, tinyVp);
    assert.ok(clampedTiny.width <= tinyVp.width);
    assert.ok(clampedTiny.height <= tinyVp.height);
    assert.ok(clampedTiny.x >= 0);
    assert.ok(clampedTiny.y >= 0);
  });

  // 11. Milestone 3A — Shadow DOM Keyboard Isolation Fix
  await test('attachKeyboardIsolation stops keydown/clipboard bubbling to Blockly without blocking Backspace/Delete', () => {
    const listeners = new Map();
    const mockPanel = {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      removeEventListener(type, fn) {
        const arr = listeners.get(type) || [];
        listeners.set(type, arr.filter((item) => item !== fn));
      },
      dispatch(event) {
        for (const fn of listeners.get(event.type) || []) {
          fn(event);
        }
      }
    };

    const cleanup = attachKeyboardIsolation(mockPanel);
    let blocklyIntercepted = false;

    for (const key of ['Backspace', 'Delete', 'ArrowLeft', 'Enter', 'c', 'v', 'x']) {
      const event = {
        type: key === 'c' ? 'copy' : key === 'v' ? 'paste' : key === 'x' ? 'cut' : 'keydown',
        key,
        stopped: false,
        defaultPrevented: false,
        stopPropagation() {
          this.stopped = true;
        },
        preventDefault() {
          this.defaultPrevented = true;
        }
      };

      mockPanel.dispatch(event);
      // Simulate document-level Blockly.onKeyDown_ only running if propagation was NOT stopped
      if (!event.stopped) {
        blocklyIntercepted = true;
      }

      assert.equal(event.stopped, true, `Event "${event.type}:${key}" must stop propagation at Shadow DOM panel`);
      assert.equal(event.defaultPrevented, false, `Event "${event.type}:${key}" must NOT be prevented by isolation`);
    }

    assert.equal(blocklyIntercepted, false);
    cleanup();
    assert.equal((listeners.get('keydown') || []).length, 0);
  });

  // 12. Runtime block discovery & Scratch programming knowledge
  await test('ScratchKnowledge discovers blocks from runtime flyout, VM extensions, and verified fallback while rejecting invalid opcodes', () => {
    const env = createMockScratchEnvironment();
    const knowledge = new ScratchKnowledge({
      getBlockly: () => env.ScratchBlocks,
      getVm: () => env.vm
    });

    const turnLeft = knowledge.discoverBlock('motion_turnleft');
    assert.equal(turnLeft.source, 'runtime-flyout');
    assert.equal(turnLeft.hasPrevious, true);
    assert.equal(turnLeft.hasNext, true);
    assert.equal(turnLeft.inputs[0].name, 'DEGREES');
    assert.equal(turnLeft.inputs[0].shadow.opcode, 'math_number');

    const forever = knowledge.discoverBlock('control_forever');
    assert.equal(forever.source, 'runtime-flyout');
    assert.equal(forever.hasNext, false);
    assert.equal(forever.inputs[0].type, 'statement');

    const extBlock = knowledge.discoverBlock('customExt_ping');
    assert.equal(extBlock.source, 'vm-extension');
    assert.equal(extBlock.inputs[0].name, 'HOST');

    // Verified fallback works even if Blockly is unmounted
    const headlessKnowledge = new ScratchKnowledge({ getBlockly: () => null, getVm: () => null });
    const fallbackFlag = headlessKnowledge.discoverBlock('event_whenflagclicked');
    assert.equal(fallbackFlag.source, 'verified-fallback');
    assert.equal(fallbackFlag.shape, 'hat');

    assert.equal(knowledge.discoverBlock('nonexistent_made_up_opcode'), null);
  });

  // 13. Workspace inspection, creation, editing, connection validation & deletion (Blockly + VM fallback)
  await test('WorkspaceController supports Blockly inspection, creation, editing, connection checks, and stack-healing deletion', async () => {
    const env = createMockScratchEnvironment();
    const storage = new StorageService(createMemoryStorage());
    const settings = new SettingsManager({ storage, events: new EventBus() });
    const knowledge = new ScratchKnowledge({ getBlockly: () => env.ScratchBlocks, getVm: () => env.vm });
    const controller = new WorkspaceController({ knowledge, settings, getVm: () => env.vm });

    // Create unrelated script to verify it is preserved
    const unrelated = await controller.createBlock({ opcode: 'motion_setrotationstyle', fields: { STYLE: 'don\'t rotate' } });
    assert.equal(unrelated.ok, true);
    assert.equal(unrelated.block.fields.STYLE, 'don\'t rotate');

    // Create main stack: flag -> move(10) -> turnright(15)
    const flag = await controller.createBlock({ opcode: 'event_whenflagclicked' });
    const move = await controller.createBlock({
      opcode: 'motion_movesteps',
      inputs: { STEPS: 25 },
      parentBlockId: flag.blockId,
      connectionType: 'next'
    });
    const turn = await controller.createBlock({
      opcode: 'motion_turnright',
      inputs: { DEGREES: 90 },
      parentBlockId: move.blockId,
      connectionType: 'next'
    });
    assert.equal(flag.ok && move.ok && turn.ok, true);
    assert.equal(move.block.inputs.STEPS.shadow.fields.NUM, '25');

    // Edit field and literal input
    const fieldRes = await controller.setBlockField({
      blockId: unrelated.blockId,
      fieldName: 'STYLE',
      value: 'all around'
    });
    assert.equal(fieldRes.ok, true);
    assert.equal(fieldRes.value, 'all around');

    const inputRes = await controller.setBlockInput({
      blockId: turn.blockId,
      inputName: 'DEGREES',
      value: 30
    });
    assert.equal(inputRes.ok, true);
    assert.equal(inputRes.input.shadow.fields.NUM, '30');

    // Connection validation: attaching a block after control_forever must fail cleanly
    const forever = await controller.createBlock({ opcode: 'control_forever' });
    const badAfterForever = await controller.createBlock({
      opcode: 'motion_movesteps',
      parentBlockId: forever.blockId,
      connectionType: 'next'
    });
    assert.equal(badAfterForever.ok, false);
    assert.match(badAfterForever.error, /no next connection/i);

    // Connection validation: attaching hat block below command block must fail cleanly
    const badHatBelow = await controller.connectBlocks({
      parentBlockId: turn.blockId,
      childBlockId: flag.blockId,
      connectionType: 'next'
    });
    assert.equal(badHatBelow.ok, false);

    // Boolean vs non-boolean value connection check
    const ifBlk = await controller.createBlock({ opcode: 'control_if' });
    const xpos = await controller.createBlock({ opcode: 'motion_xposition' });
    const mdown = await controller.createBlock({ opcode: 'sensing_mousedown' });
    const badBool = await controller.connectBlocks({
      parentBlockId: ifBlk.blockId,
      childBlockId: xpos.blockId,
      connectionType: 'boolean',
      inputName: 'CONDITION'
    });
    assert.equal(badBool.ok, false);
    assert.match(badBool.error, /Boolean/i);

    const goodBool = await controller.connectBlocks({
      parentBlockId: ifBlk.blockId,
      childBlockId: mdown.blockId,
      connectionType: 'boolean',
      inputName: 'CONDITION'
    });
    assert.equal(goodBool.ok, true);

    // Delete middle block (`move`) with deleteSubtree=false -> heals stack (flag.next === turn)
    const delMid = await controller.deleteBlock({ blockId: move.blockId, deleteSubtree: false });
    assert.equal(delMid.ok, true);
    const missingCheck = await controller.inspectBlock({ blockId: move.blockId });
    assert.equal(missingCheck.ok, false);

    const scriptCheck = await controller.inspectScript({ rootBlockId: flag.blockId });
    assert.equal(scriptCheck.ok, true);
    assert.equal(scriptCheck.tree.nextId, turn.blockId);

    // Unrelated script remained intact
    const wsSummary = await controller.inspectWorkspace();
    assert.equal(wsSummary.ok, true);
    assert.ok(wsSummary.scripts.some((s) => s.rootBlockId === unrelated.blockId));
  });

  await test('WorkspaceController VM fallback works when Blockly is unavailable', async () => {
    const env = createMockScratchEnvironment();
    const storage = new StorageService(createMemoryStorage());
    const settings = new SettingsManager({ storage, events: new EventBus() });
    const knowledge = new ScratchKnowledge({ getBlockly: () => null, getVm: () => env.vm });
    const controller = new WorkspaceController({ knowledge, settings, getVm: () => env.vm });

    const flag = await controller.createBlock({ opcode: 'event_whenflagclicked' });
    const forever = await controller.createBlock({
      opcode: 'control_forever',
      parentBlockId: flag.blockId,
      connectionType: 'next'
    });
    const turn = await controller.createBlock({
      opcode: 'motion_turnleft',
      inputs: { DEGREES: 45 },
      parentBlockId: forever.blockId,
      connectionType: 'statement',
      inputName: 'SUBSTACK'
    });

    assert.equal(flag.ok && forever.ok && turn.ok, true);
    const ws = await controller.inspectWorkspace();
    assert.equal(ws.backend, 'vm');
    assert.equal(ws.scriptCount, 1);
    assert.ok(ws.scripts[0].summary.includes('motion_turnleft (DEGREES=45)'));

    const del = await controller.deleteBlock({ blockId: flag.blockId, deleteSubtree: true });
    assert.equal(del.ok, true);
    const wsAfter = await controller.inspectWorkspace();
    assert.equal(wsAfter.blockCount, 0);
  });

  // 14. Teacher Mode enforcement & invalid operation handling
  await test('Teacher Mode omits mutating tools and blocks every mutation at both registry and workspace layers', async () => {
    const env = createMockScratchEnvironment();
    const storage = new StorageService(createMemoryStorage());
    const settings = new SettingsManager({ storage, events: new EventBus() });
    const knowledge = new ScratchKnowledge({ getBlockly: () => env.ScratchBlocks, getVm: () => env.vm });
    const controller = new WorkspaceController({ knowledge, settings, getVm: () => env.vm });
    const registry = new WorkspaceToolRegistry({ knowledge, workspace: controller, settings });

    // Seed one block while Teacher Mode is OFF
    const seeded = await controller.createBlock({ opcode: 'event_whenflagclicked' });
    assert.equal(seeded.ok, true);

    settings.setTeacherMode(true);
    const advertisedNames = registry.getToolsForAssistant().map((t) => t.name);
    assert.deepEqual(advertisedNames, [
      'discover_blocks',
      'inspect_workspace',
      'inspect_script',
      'inspect_block',
      'verify_script'
    ]);

    // Read-only tools succeed in Teacher Mode
    const readWs = await registry.executeTool('inspect_workspace', {});
    assert.equal(readWs.ok, true);
    const readDisc = await registry.executeTool('discover_blocks', { opcode: 'motion_turnleft' });
    assert.equal(readDisc.ok, true);

    // Every mutating tool is blocked at registry AND directly at WorkspaceController
    const mutatingCalls = [
      ['create_block', { opcode: 'motion_movesteps' }],
      ['set_block_field', { blockId: seeded.blockId, fieldName: 'X', value: '1' }],
      ['set_block_input', { blockId: seeded.blockId, inputName: 'STEPS', value: 5 }],
      ['connect_blocks', { parentBlockId: seeded.blockId, childBlockId: seeded.blockId, connectionType: 'next' }],
      ['delete_block', { blockId: seeded.blockId }]
    ];
    for (const [toolName, args] of mutatingCalls) {
      const res = await registry.executeTool(toolName, args);
      assert.equal(res.ok, false);
      assert.equal(res.blockedByTeacherMode, true);
    }

    const directBlock = await controller.createBlock({ opcode: 'motion_movesteps' });
    assert.equal(directBlock.ok, false);
    assert.equal(directBlock.blockedByTeacherMode, true);

    // Invalid operations return structured errors
    settings.setTeacherMode(false);
    const unknownTool = await registry.executeTool('eval_js', { code: 'alert(1)' });
    assert.equal(unknownTool.ok, false);
    const missingArg = await registry.executeTool('create_block', {});
    assert.equal(missingArg.ok, false);
    const badTarget = await controller.inspectWorkspace({ targetName: 'DoesNotExist' });
    assert.equal(badTarget.ok, false);
  });

  // 15. End-to-End Acceptance Test: Green Flag -> Forever -> Turn Counterclockwise 45 Degrees
  await test('Acceptance Test: natural-language request builds verified Green Flag -> Forever -> Turn Left 45 script', async () => {
    const env = createMockScratchEnvironment();
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    settings.setApiKey('sk-accept', 'openai');
    settings.setSelectedModel('gpt-4o', 'openai');

    const knowledge = new ScratchKnowledge({ getBlockly: () => env.ScratchBlocks, getVm: () => env.vm });
    const controller = new WorkspaceController({ knowledge, settings, getVm: () => env.vm });
    const toolRegistry = new WorkspaceToolRegistry({ knowledge, workspace: controller, settings });

    // Track real IDs created dynamically during the tool loop
    let step = 0;
    let flagId = null;
    let foreverId = null;
    let turnId = null;

    events.on('chat:tool-event', ({ toolName, result }) => {
      if (toolName === 'create_block' && result.ok) {
        if (result.block.opcode === 'event_whenflagclicked') flagId = result.blockId;
        if (result.block.opcode === 'control_forever') foreverId = result.blockId;
        if (result.block.opcode === 'motion_turnleft') turnId = result.blockId;
      }
    });

    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: (_url, opts) => {
          const payload = JSON.parse(opts.body);
          assert.ok(Array.isArray(payload.tools) && payload.tools.length === 12);
          step += 1;

          if (step === 1) {
            return {
              stream: createSSEStream([
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"discover_blocks","arguments":"{\\"search\\":\\"turn\\"}"}}]}}]}\n\n',
                'data: [DONE]\n\n'
              ])
            };
          }
          if (step === 2) {
            return {
              stream: createSSEStream([
                'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c2","function":{"name":"create_block","arguments":"{\\"opcode\\":\\"event_whenflagclicked\\"}"}}]}}]}\n\n',
                'data: [DONE]\n\n'
              ])
            };
          }
          if (step === 3) {
            const args = JSON.stringify({
              opcode: 'control_forever',
              parentBlockId: flagId,
              connectionType: 'next'
            });
            return {
              stream: createSSEStream([
                `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c3","function":{"name":"create_block","arguments":${JSON.stringify(args)}}}]}}]}\n\n`,
                'data: [DONE]\n\n'
              ])
            };
          }
          if (step === 4) {
            const args = JSON.stringify({
              opcode: 'motion_turnleft',
              inputs: { DEGREES: 45 },
              parentBlockId: foreverId,
              connectionType: 'statement',
              inputName: 'SUBSTACK'
            });
            return {
              stream: createSSEStream([
                `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c4","function":{"name":"create_block","arguments":${JSON.stringify(args)}}}]}}]}\n\n`,
                'data: [DONE]\n\n'
              ])
            };
          }
          if (step === 5) {
            const args = JSON.stringify({ rootBlockId: flagId });
            return {
              stream: createSSEStream([
                `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c5","function":{"name":"inspect_script","arguments":${JSON.stringify(args)}}}]}}]}\n\n`,
                'data: [DONE]\n\n'
              ])
            };
          }
          return {
            stream: createSSEStream([
              'data: {"choices":[{"delta":{"content":"Done! Created a Green Flag -> Forever -> Turn Left 45 degrees script in Sprite1."},"finish_reason":"stop"}]}\n\n',
              'data: [DONE]\n\n'
            ])
          };
        }
      }
    ]);

    const registry = new ProviderRegistry([new OpenAIProvider({ fetchFn: mock.fn })]);
    const engine = new AssistantEngine({
      settings,
      providers: registry,
      events,
      toolRegistry
    });

    const reply = await engine.sendMessage(
      'Make it so that when the green flag is clicked, the sprite forever rotates 45 degrees counterclockwise.'
    );

    assert.equal(reply.role, 'assistant');
    assert.equal(reply.status, 'complete');
    assert.equal(reply.meta.toolRuns.length, 5);
    assert.ok(reply.meta.toolRuns.every((r) => r.ok));

    // Verify actual Blockly workspace & synced VM block hierarchy
    const inspected = await controller.inspectScript({ rootBlockId: flagId });
    assert.equal(inspected.ok, true);
    assert.equal(inspected.tree.opcode, 'event_whenflagclicked');
    assert.equal(inspected.tree.next.opcode, 'control_forever');
    const innerTurn = inspected.tree.next.inputs.SUBSTACK.block;
    assert.equal(innerTurn.opcode, 'motion_turnleft');
    assert.equal(innerTurn.inputs.DEGREES.shadow.opcode, 'math_number');
    assert.equal(innerTurn.inputs.DEGREES.shadow.fields.NUM, '45');

    // Confirm synced VM blocks match
    const vmBlocks = env.sprite1.blocks._blocks;
    assert.equal(vmBlocks[flagId].opcode, 'event_whenflagclicked');
    assert.equal(vmBlocks[flagId].next, foreverId);
    assert.equal(vmBlocks[foreverId].inputs.SUBSTACK.block, turnId);
    const degShadowId = vmBlocks[turnId].inputs.DEGREES.shadow;
    assert.equal(vmBlocks[degShadowId].fields.NUM.value, '45');
  });

  // ===========================================================================
  // Nested Block Reliability, Structural Verification, Repair & Privacy Tests
  // ===========================================================================

  function createWorkspaceStack({ useBlockly = true } = {}) {
    const env = createMockScratchEnvironment();
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    const knowledge = new ScratchKnowledge({
      getBlockly: useBlockly ? () => env.ScratchBlocks : () => null,
      getVm: () => env.vm
    });
    const workspace = new WorkspaceController({ knowledge, settings, getVm: () => env.vm });
    const verifier = new ScriptVerifier({ knowledge, workspace });
    const repairer = new ScriptRepairer({ knowledge, workspace, verifier, settings });
    const planner = new ScriptPlanner({ knowledge, workspace, verifier, repairer, settings });
    const registry = new WorkspaceToolRegistry({
      knowledge,
      workspace,
      settings,
      verifier,
      repairer,
      planner
    });
    return { env, storage, events, settings, knowledge, workspace, verifier, repairer, planner, registry };
  }

  // Test A: Basic nested conditional (Blockly & VM)
  await test('Test A: nested conditional places change x (-10) inside if.SUBSTACK (Blockly & VM)', async () => {
    const plan = {
      script: [
        { opcode: 'event_whenflagclicked' },
        {
          opcode: 'control_forever',
          statements: {
            SUBSTACK: [
              {
                opcode: 'control_if',
                inputs: {
                  CONDITION: { opcode: 'sensing_keypressed', inputs: { KEY_OPTION: 'left arrow' } }
                },
                statements: {
                  SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }]
                }
              }
            ]
          }
        }
      ]
    };

    for (const useBlockly of [true, false]) {
      const { workspace, registry, env } = createWorkspaceStack({ useBlockly });
      const res = await registry.executeTool('build_script', plan);
      assert.equal(res.ok, true);
      assert.equal(res.verified, true);
      assert.equal(res.status, 'created_and_verified');
      assert.equal(res.backend, useBlockly ? 'blockly' : 'vm');

      const inspected = await workspace.inspectScript({ rootBlockId: res.rootBlockId });
      assert.equal(inspected.ok, true);
      const foreverNode = inspected.tree.next;
      assert.equal(foreverNode.opcode, 'control_forever');
      const ifNode = foreverNode.inputs.SUBSTACK.block;
      assert.equal(ifNode.opcode, 'control_if');
      assert.equal(ifNode.inputs.CONDITION.block.opcode, 'sensing_keypressed');
      assert.equal(ifNode.inputs.CONDITION.block.inputs.KEY_OPTION.shadow.fields.KEY_OPTION, 'left arrow');
      assert.equal(ifNode.inputs.SUBSTACK.block.opcode, 'motion_changexby');
      assert.equal(ifNode.inputs.SUBSTACK.block.inputs.DX.shadow.fields.NUM, '-10');
      assert.equal(ifNode.next, null, 'change x must NOT be attached to if.next');

      const vmBlocks = env.sprite1.blocks._blocks;
      assert.equal(vmBlocks[ifNode.id].next, null);
      assert.equal(vmBlocks[ifNode.id].inputs.SUBSTACK.block, ifNode.inputs.SUBSTACK.block.id);
    }
  });

  // Test B: Two independent conditionals inside forever
  await test('Test B: two independent conditionals inside forever own separate SUBSTACKs', async () => {
    const { registry, workspace } = createWorkspaceStack({ useBlockly: true });
    const res = await registry.executeTool('build_script', {
      script: [
        { opcode: 'event_whenflagclicked' },
        {
          opcode: 'control_forever',
          statements: {
            SUBSTACK: [
              {
                opcode: 'control_if',
                inputs: {
                  CONDITION: { opcode: 'sensing_keypressed', inputs: { KEY_OPTION: 'left arrow' } }
                },
                statements: {
                  SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }]
                }
              },
              {
                opcode: 'control_if',
                inputs: {
                  CONDITION: { opcode: 'sensing_keypressed', inputs: { KEY_OPTION: 'right arrow' } }
                },
                statements: {
                  SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: 10 } }]
                }
              }
            ]
          }
        }
      ]
    });

    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    const inspected = await workspace.inspectScript({ rootBlockId: res.rootBlockId });
    const if1 = inspected.tree.next.inputs.SUBSTACK.block;
    const if2 = if1.next;
    assert.equal(if1.opcode, 'control_if');
    assert.equal(if2.opcode, 'control_if');
    assert.equal(if1.inputs.CONDITION.block.inputs.KEY_OPTION.shadow.fields.KEY_OPTION, 'left arrow');
    assert.equal(if1.inputs.SUBSTACK.block.inputs.DX.shadow.fields.NUM, '-10');
    assert.equal(if2.inputs.CONDITION.block.inputs.KEY_OPTION.shadow.fields.KEY_OPTION, 'right arrow');
    assert.equal(if2.inputs.SUBSTACK.block.inputs.DX.shadow.fields.NUM, '10');
    assert.equal(if2.next, null);
  });

  // Test C: Nested loops and conditionals
  await test('Test C: nested loop containing conditional with another nested conditional inside it', async () => {
    const { registry, workspace } = createWorkspaceStack({ useBlockly: true });
    const res = await registry.executeTool('build_script', {
      script: [
        { opcode: 'event_whenflagclicked' },
        {
          opcode: 'control_repeat',
          inputs: { TIMES: 10 },
          statements: {
            SUBSTACK: [
              {
                opcode: 'control_if',
                inputs: { CONDITION: { opcode: 'sensing_mousedown' } },
                statements: {
                  SUBSTACK: [
                    {
                      opcode: 'control_if',
                      inputs: {
                        CONDITION: { opcode: 'sensing_keypressed', inputs: { KEY_OPTION: 'space' } }
                      },
                      statements: {
                        SUBSTACK: [{ opcode: 'motion_movesteps', inputs: { STEPS: 5 } }]
                      }
                    }
                  ]
                }
              }
            ]
          }
        },
        { opcode: 'looks_hide' }
      ]
    });

    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    const inspected = await workspace.inspectScript({ rootBlockId: res.rootBlockId });
    const repeatNode = inspected.tree.next;
    assert.equal(repeatNode.opcode, 'control_repeat');
    assert.equal(repeatNode.next.opcode, 'looks_hide');
    const outerIf = repeatNode.inputs.SUBSTACK.block;
    const innerIf = outerIf.inputs.SUBSTACK.block;
    const moveNode = innerIf.inputs.SUBSTACK.block;
    assert.equal(outerIf.opcode, 'control_if');
    assert.equal(innerIf.opcode, 'control_if');
    assert.equal(moveNode.opcode, 'motion_movesteps');
    assert.equal(moveNode.inputs.STEPS.shadow.fields.NUM, '5');
  });

  // Test D: Boolean and nested numeric reporter inputs
  await test('Test D: connects Boolean reporter and nested numeric reporter inputs and rejects mismatched types', async () => {
    const { registry, workspace } = createWorkspaceStack({ useBlockly: true });
    const res = await registry.executeTool('build_script', {
      script: [
        { opcode: 'event_whenflagclicked' },
        {
          opcode: 'control_if_else',
          inputs: {
            CONDITION: { opcode: 'sensing_mousedown' }
          },
          statements: {
            SUBSTACK: [
              {
                opcode: 'motion_changexby',
                inputs: {
                  DX: {
                    opcode: 'operator_add',
                    inputs: {
                      NUM1: { opcode: 'motion_xposition' },
                      NUM2: 5
                    }
                  }
                }
              }
            ],
            SUBSTACK2: [{ opcode: 'motion_ifonedgebounce' }]
          }
        }
      ]
    });

    assert.equal(res.ok, true);
    assert.equal(res.verified, true);
    const inspected = await workspace.inspectScript({ rootBlockId: res.rootBlockId });
    const ifElse = inspected.tree.next;
    assert.equal(ifElse.opcode, 'control_if_else');
    assert.equal(ifElse.inputs.CONDITION.block.opcode, 'sensing_mousedown');
    const changeX = ifElse.inputs.SUBSTACK.block;
    assert.equal(changeX.inputs.DX.block.opcode, 'operator_add');
    assert.equal(changeX.inputs.DX.block.inputs.NUM1.block.opcode, 'motion_xposition');
    assert.equal(changeX.inputs.DX.block.inputs.NUM2.shadow.fields.NUM, '5');
    assert.equal(ifElse.inputs.SUBSTACK2.block.opcode, 'motion_ifonedgebounce');

    // Type mismatch: numeric reporter cannot go into CONDITION
    const badRes = await registry.executeTool('build_script', {
      script: [
        {
          opcode: 'control_if',
          inputs: { CONDITION: { opcode: 'motion_xposition' } }
        }
      ]
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.status, 'invalid_plan');
    assert.match(badRes.error, /Boolean/i);
  });

  // Test E: Deliberately incorrect connection (next vs SUBSTACK)
  await test('Test E: rejects conflicting next+inputName and catches wrong-slot placement during verification', async () => {
    const { workspace, verifier } = createWorkspaceStack({ useBlockly: true });

    const flag = await workspace.createBlock({ opcode: 'event_whenflagclicked' });
    const ifBlk = await workspace.createBlock({
      opcode: 'control_if',
      parentBlockId: flag.blockId,
      connectionType: 'next'
    });

    // Reject conflicting parameters: connectionType: 'next' + inputName: 'SUBSTACK'
    const badCreate = await workspace.createBlock({
      opcode: 'motion_changexby',
      inputs: { DX: -10 },
      parentBlockId: ifBlk.blockId,
      connectionType: 'next',
      inputName: 'SUBSTACK'
    });
    assert.equal(badCreate.ok, false);
    assert.match(badCreate.error, /Conflicting connection parameters/i);

    // Omitting connectionType while specifying inputName='SUBSTACK' infers 'statement' safely
    const inferredCreate = await workspace.createBlock({
      opcode: 'motion_changexby',
      inputs: { DX: -10 },
      parentBlockId: ifBlk.blockId,
      inputName: 'SUBSTACK'
    });
    assert.equal(inferredCreate.ok, true);
    const parentAfterInfer = await workspace.inspectBlock({ blockId: ifBlk.blockId });
    assert.equal(parentAfterInfer.block.inputs.SUBSTACK.blockId, inferredCreate.blockId);

    // Deliberately move change x onto if.next instead of if.SUBSTACK -> verifier MUST catch wrong_slot
    await workspace.connectBlocks({
      parentBlockId: ifBlk.blockId,
      childBlockId: inferredCreate.blockId,
      connectionType: 'next'
    });

    const ver = await verifier.verifyScript({
      rootBlockId: flag.blockId,
      plan: {
        script: [
          { opcode: 'event_whenflagclicked' },
          {
            opcode: 'control_if',
            statements: {
              SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }]
            }
          }
        ]
      }
    });
    assert.equal(ver.verified, false);
    assert.ok(ver.mismatches.some((m) => m.type === 'wrong_slot' && m.expectedSlot === 'SUBSTACK'));
  });

  // Test F: Workspace-grounded reporting when plan differs from workspace
  await test('Test F: assistant reports actual workspace structure when verification fails instead of trusting false LLM summary', async () => {
    const { events, settings, workspace, registry: toolRegistry } = createWorkspaceStack({ useBlockly: true });
    settings.setApiKey('sk-ground', 'openai');
    settings.setSelectedModel('gpt-4o', 'openai');

    // Construct the classic broken script in workspace (change x on if.next instead of if.SUBSTACK)
    const flag = await workspace.createBlock({ opcode: 'event_whenflagclicked' });
    const ifBlk = await workspace.createBlock({
      opcode: 'control_if',
      parentBlockId: flag.blockId,
      connectionType: 'next'
    });
    await workspace.createBlock({
      opcode: 'motion_changexby',
      inputs: { DX: -10 },
      parentBlockId: ifBlk.blockId,
      connectionType: 'next'
    });

    let turn = 0;
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: () => {
          turn += 1;
          if (turn === 1) {
            const verifyArgs = JSON.stringify({
              rootBlockId: flag.blockId,
              script: [
                { opcode: 'event_whenflagclicked' },
                {
                  opcode: 'control_if',
                  statements: {
                    SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }]
                  }
                }
              ]
            });
            return {
              stream: createSSEStream([
                `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"v1","function":{"name":"verify_script","arguments":${JSON.stringify(verifyArgs)}}}]}}]}\n\n`,
                'data: [DONE]\n\n'
              ])
            };
          }
          // Simulate an LLM erroneously claiming the script succeeded!
          return {
            stream: createSSEStream([
              'data: {"choices":[{"delta":{"content":"All done! The change x block is inside the if statement."},"finish_reason":"stop"}]}\n\n',
              'data: [DONE]\n\n'
            ])
          };
        }
      }
    ]);

    const registry = new ProviderRegistry([new OpenAIProvider({ fetchFn: mock.fn })]);
    const engine = new AssistantEngine({ settings, providers: registry, events, toolRegistry });

    const reply = await engine.sendMessage('Check if change x is inside the if block.');
    assert.equal(reply.meta.workspaceReport.status, 'verification_failed');
    assert.equal(reply.meta.workspaceReport.verified, false);
    assert.match(reply.content, /Workspace status \(verification_failed\)/i);
    assert.match(reply.content, /\[SUBSTACK\]: \(empty\)/);
  });

  // Test G: Safe repair without duplicating blocks and while preserving unrelated scripts
  await test('Test G: repair restores broken nested hierarchy without duplicates and preserves unrelated scripts', async () => {
    for (const useBlockly of [true, false]) {
      const { workspace, registry } = createWorkspaceStack({ useBlockly });

      // Seed unrelated script that must remain untouched
      const unrelated = await workspace.createBlock({
        opcode: 'motion_setrotationstyle',
        fields: { STYLE: "don't rotate" }
      });

      // Build the buggy script from the issue report + detached Boolean reporter
      const flag = await workspace.createBlock({ opcode: 'event_whenflagclicked' });
      const forever = await workspace.createBlock({
        opcode: 'control_forever',
        parentBlockId: flag.blockId,
        connectionType: 'next'
      });
      const ifBlk = await workspace.createBlock({
        opcode: 'control_if',
        parentBlockId: forever.blockId,
        connectionType: 'statement',
        inputName: 'SUBSTACK'
      });
      const changeX = await workspace.createBlock({
        opcode: 'motion_changexby',
        inputs: { DX: -10 },
        parentBlockId: ifBlk.blockId,
        connectionType: 'next' // BUG: placed on if.next instead of if.SUBSTACK!
      });
      const detachedKey = await workspace.createBlock({
        opcode: 'sensing_keypressed',
        inputs: { KEY_OPTION: 'left arrow' }
      });

      const snapBefore = await workspace.getWorkspaceSnapshot();
      assert.equal(snapBefore.blockCount, 6);

      const repairRes = await registry.executeTool('repair_script', {
        rootBlockId: flag.blockId,
        script: [
          { opcode: 'event_whenflagclicked' },
          {
            opcode: 'control_forever',
            statements: {
              SUBSTACK: [
                {
                  opcode: 'control_if',
                  inputs: {
                    CONDITION: { opcode: 'sensing_keypressed', inputs: { KEY_OPTION: 'left arrow' } }
                  },
                  statements: {
                    SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }]
                  }
                }
              ]
            }
          }
        ]
      });

      assert.equal(repairRes.ok, true);
      assert.equal(repairRes.repaired, true);
      assert.equal(repairRes.verified, true);
      assert.equal(repairRes.status, 'repaired_and_verified');

      const snapAfter = await workspace.getWorkspaceSnapshot();
      // Zero duplicate blocks created! Same 6 non-shadow blocks exist
      assert.equal(snapAfter.blockCount, 6);
      // Same exact block IDs were moved cleanly into place
      assert.equal(snapAfter.blocksById[changeX.blockId].parentId, ifBlk.blockId);
      assert.equal(snapAfter.blocksById[changeX.blockId].parentSlot, 'SUBSTACK');
      assert.equal(snapAfter.blocksById[detachedKey.blockId].parentId, ifBlk.blockId);
      assert.equal(snapAfter.blocksById[detachedKey.blockId].parentSlot, 'CONDITION');
      assert.equal(snapAfter.blocksById[ifBlk.blockId].nextId, null);
      // Unrelated script remained intact
      assert.equal(snapAfter.blocksById[unrelated.blockId].fields.STYLE, "don't rotate");
    }
  });

  // Test H: Teacher Mode strictly blocks build_script and repair_script while allowing inspect/verify
  await test('Test H: Teacher Mode allows inspect/verify tools while strictly blocking build_script and repair_script', async () => {
    const { settings, workspace, planner, repairer, registry } = createWorkspaceStack({ useBlockly: true });

    const flag = await workspace.createBlock({ opcode: 'event_whenflagclicked' });
    const ifBlk = await workspace.createBlock({
      opcode: 'control_if',
      parentBlockId: flag.blockId,
      connectionType: 'next'
    });
    await workspace.createBlock({
      opcode: 'motion_changexby',
      inputs: { DX: -10 },
      parentBlockId: ifBlk.blockId,
      connectionType: 'next'
    });

    settings.setTeacherMode(true);

    const expectedPlan = {
      rootBlockId: flag.blockId,
      script: [
        { opcode: 'event_whenflagclicked' },
        {
          opcode: 'control_if',
          statements: { SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }] }
        }
      ]
    };

    // Inspection and read-only structural verification work in Teacher Mode
    const readInspect = await registry.executeTool('inspect_script', { rootBlockId: flag.blockId });
    assert.equal(readInspect.ok, true);
    const readVerify = await registry.executeTool('verify_script', expectedPlan);
    assert.equal(readVerify.verified, false);
    assert.ok(readVerify.mismatches.some((m) => m.type === 'wrong_slot'));

    // Repair and build_script are blocked across registry, planner, and repairer
    const blockedBuild = await registry.executeTool('build_script', expectedPlan);
    assert.equal(blockedBuild.ok, false);
    assert.equal(blockedBuild.blockedByTeacherMode, true);

    const blockedRepair = await registry.executeTool('repair_script', expectedPlan);
    assert.equal(blockedRepair.ok, false);
    assert.equal(blockedRepair.blockedByTeacherMode, true);

    const directPlan = await planner.executePlan(expectedPlan);
    assert.equal(directPlan.blockedByTeacherMode, true);

    const directRepair = await repairer.repairScript(expectedPlan);
    assert.equal(directRepair.blockedByTeacherMode, true);

    // Confirm workspace was NOT altered
    const afterSnap = await workspace.inspectBlock({ blockId: ifBlk.blockId });
    assert.equal(afterSnap.block.inputs.SUBSTACK.blockId, null);
  });

  // Test I: Public-release privacy & generic defaults audit
  await test('Test I: source, system prompts, metadata, and production bundle contain zero personal/developer identity info', () => {
    const scanFiles = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === 'build') continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (!entry.name.endsWith('package-lock.json')) scanFiles.push(full);
      }
    };
    walk(ROOT_DIR);

    const forbiddenPatterns = [
      /@gmail\.com/i,
      /@outlook\.com/i,
      /@yahoo\.com/i,
      /@proton\.me/i,
      new RegExp('C:\\\\' + '\\\\Users\\\\' + '\\\\', 'i'),
      new RegExp('/Use' + 'rs/', 'i')
    ];

    for (const file of scanFiles) {
      const content = fs.readFileSync(file, 'utf8');
      for (const pat of forbiddenPatterns) {
        assert.equal(
          pat.test(content),
          false,
          `Privacy audit failed: matched ${pat} in ${path.relative(ROOT_DIR, file)}`
        );
      }
    }

    const storage = new StorageService(createMemoryStorage());
    const settings = new SettingsManager({ storage, events: new EventBus() });
    const prompt = buildSystemPrompt({ settings });
    for (const pat of [...forbiddenPatterns, /created by/i, /made by/i]) {
      assert.equal(pat.test(prompt), false, `System prompt matched forbidden identity pattern: ${pat}`);
    }

    const prodText = fs.readFileSync(PROD_BUNDLE, 'utf8');
    for (const pat of forbiddenPatterns) {
      assert.equal(pat.test(prodText), false, `Production bundle matched forbidden pattern: ${pat}`);
    }
  });

  // ===========================================================================
  // Native Scratchblocks Visual Rendering & Performance Tests (SB-A through SB-L)
  // ===========================================================================

  function createMockDomEnvironment() {
    function makeClassList(el, attrs) {
      const set = new Set();
      const syncFromString = (str) => {
        set.clear();
        for (const cls of String(str || '').split(/\s+/).filter(Boolean)) set.add(cls);
      };
      const flush = () => {
        el._className = [...set].join(' ');
        if (el._className) attrs.set('class', el._className);
        else attrs.delete('class');
      };
      return {
        _syncFromString: syncFromString,
        add: (...names) => {
          for (const n of names) if (n) set.add(n);
          flush();
        },
        remove: (...names) => {
          for (const n of names) set.delete(n);
          flush();
        },
        contains: (n) => set.has(n),
        toggle: (n, force) => {
          const shouldAdd = force === undefined ? !set.has(n) : Boolean(force);
          if (shouldAdd) set.add(n);
          else set.delete(n);
          flush();
          return shouldAdd;
        }
      };
    }

    const doc = {
      head: null,
      createTextNode(val) {
        return {
          nodeType: 3,
          nodeName: '#text',
          textContent: String(val ?? ''),
          parentNode: null,
          childNodes: [],
          children: [],
          cloneNode() {
            return doc.createTextNode(this.textContent);
          },
          remove() {
            if (!this.parentNode) return;
            const idx = this.parentNode.childNodes.indexOf(this);
            if (idx !== -1) this.parentNode.childNodes.splice(idx, 1);
            this.parentNode = null;
          }
        };
      },
      createCDATASection(val) {
        return doc.createTextNode(val);
      },
      createElement(tag) {
        return doc.createElementNS('http://www.w3.org/1999/xhtml', tag);
      },
      createElementNS(ns, tag) {
        const attrs = new Map();
        const listeners = new Map();
        const el = {
          nodeType: 1,
          namespaceURI: ns,
          tagName: String(tag),
          nodeName: String(tag),
          ownerDocument: doc,
          parentNode: null,
          childNodes: [],
          style: {},
          dataset: {},
          _className: '',
          _textContent: '',
          value: '',
          checked: false,
          disabled: false,
          clientWidth: 392,
          clientHeight: 500,
          scrollHeight: 500,
          scrollTop: 0,
          focus() {},
          get children() {
            return el.childNodes.filter((c) => c.nodeType === 1);
          },
          get className() {
            return el._className;
          },
          set className(v) {
            el._className = String(v || '');
            el.classList._syncFromString(el._className);
            attrs.set('class', el._className);
          },
          get textContent() {
            if (el.childNodes.length === 0) return el._textContent;
            return el.childNodes.map((c) => c.textContent || '').join('');
          },
          set textContent(v) {
            el._textContent = String(v ?? '');
            el.childNodes = [];
          },
          get attributes() {
            const list = [...attrs.entries()].map(([name, value]) => ({ name, value }));
            list.item = (idx) => list[idx];
            return list;
          },
          setAttribute(name, val) {
            const key = String(name);
            const strVal = String(val);
            attrs.set(key, strVal);
            if (key === 'class') {
              el._className = strVal;
              el.classList._syncFromString(strVal);
            }
          },
          setAttributeNS(_ns, name, val) {
            el.setAttribute(name, val);
          },
          getAttribute(name) {
            const key = String(name);
            return attrs.has(key) ? attrs.get(key) : null;
          },
          removeAttribute(name) {
            attrs.delete(String(name));
          },
          appendChild(child) {
            if (!child) return child;
            if (child.nodeType === 11) {
              for (const sub of [...child.childNodes]) el.appendChild(sub);
              child.childNodes = [];
              return child;
            }
            if (child.parentNode && child.parentNode !== el) {
              child.remove?.();
            }
            child.parentNode = el;
            el.childNodes.push(child);
            return child;
          },
          replaceChild(nextNode, oldNode) {
            const idx = el.childNodes.indexOf(oldNode);
            if (idx === -1) return el.appendChild(nextNode);
            oldNode.parentNode = null;
            if (nextNode.parentNode) nextNode.remove?.();
            nextNode.parentNode = el;
            el.childNodes[idx] = nextNode;
            return oldNode;
          },
          replaceChildren(...nodes) {
            for (const c of el.childNodes) c.parentNode = null;
            el.childNodes = [];
            for (const n of nodes) el.appendChild(n);
          },
          remove() {
            if (!el.parentNode) return;
            const idx = el.parentNode.childNodes.indexOf(el);
            if (idx !== -1) el.parentNode.childNodes.splice(idx, 1);
            el.parentNode = null;
          },
          querySelector(sel) {
            return el.querySelectorAll(sel)[0] || null;
          },
          querySelectorAll(sel) {
            const matches = [];
            const walk = (node) => {
              for (const child of node.children || []) {
                if (sel === 'style[data-turboai-sb="1"]') {
                  if (child.tagName.toLowerCase() === 'style' && child.getAttribute('data-turboai-sb') === '1') {
                    matches.push(child);
                  }
                } else if (sel.startsWith('.')) {
                  if (child.classList.contains(sel.slice(1))) matches.push(child);
                } else if (child.tagName.toLowerCase() === sel.toLowerCase()) {
                  matches.push(child);
                }
                walk(child);
              }
            };
            walk(el);
            return matches;
          },
          cloneNode(deep = false) {
            const copy = doc.createElementNS(el.namespaceURI, el.tagName);
            for (const [k, v] of attrs.entries()) copy.setAttribute(k, v);
            copy._textContent = el._textContent;
            if (deep) {
              for (const child of el.childNodes) copy.appendChild(child.cloneNode(true));
            }
            return copy;
          },
          addEventListener(type, fn) {
            if (!listeners.has(type)) listeners.set(type, []);
            listeners.get(type).push(fn);
          },
          removeEventListener(type, fn) {
            const arr = listeners.get(type) || [];
            listeners.set(type, arr.filter((f) => f !== fn));
          },
          dispatchEvent(ev) {
            for (const fn of listeners.get(ev.type) || []) fn(ev);
          },
          getContext(kind) {
            if (kind === '2d') {
              return {
                font: '',
                measureText: (txt) => ({ width: String(txt || '').length * 7.2 })
              };
            }
            return null;
          }
        };
        el.classList = makeClassList(el, attrs);
        return el;
      },
      createDocumentFragment() {
        return {
          nodeType: 11,
          childNodes: [],
          appendChild(child) {
            if (child) this.childNodes.push(child);
            return child;
          }
        };
      }
    };

    doc.head = doc.createElement('head');
    const mockWindow = {
      document: doc,
      DOMParser: class {
        parseFromString() {
          return doc;
        }
      },
      XMLSerializer: class {
        serializeToString(node) {
          return `<${node.tagName} />`;
        }
      }
    };

    const serializeSvgText = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) return node.textContent || '';
      const cls = node.getAttribute?.('class') || '';
      const text = node._textContent || '';
      const childStr = (node.childNodes || []).map(serializeSvgText).join(' ');
      return `${node.tagName}[${cls}]:${text} ${childStr}`;
    };

    return { doc, mockWindow, serializeSvgText };
  }

  function withMockDocument(doc, fn) {
    const prevDoc = globalThis.document;
    globalThis.document = doc;
    return Promise.resolve()
      .then(fn)
      .finally(() => {
        if (prevDoc === undefined) delete globalThis.document;
        else globalThis.document = prevDoc;
      });
  }

  // Test SB-A: Basic Scratchblocks rendering with official scratchblocks API & Shadow DOM styles
  await test('Test SB-A: renders basic Scratchblocks snippet into sanitized SVG card with Shadow DOM styles', async () => {
    const { doc, mockWindow, serializeSvgText } = createMockDomEnvironment();
    const realEngine = initScratchblocks(mockWindow);
    const renderer = new ScratchblocksRenderer({ engine: realEngine });
    const shadowRoot = doc.createElement('shadow-root');

    await withMockDocument(doc, async () => {
      const card = renderer.createBlockElement('when green flag clicked\nmove (10) steps', {
        shadowRoot,
        containerWidth: 360
      });

      assert.equal(card.ok, true);
      assert.equal(card.fallback, false);
      assert.equal(card.scriptCount, 1);
      assert.equal(card.blockCount, 2);

      // Verify Shadow DOM style injected once and idempotent
      assert.equal(shadowRoot.querySelectorAll('style[data-turboai-sb="1"]').length, 1);
      renderer.ensureShadowStyles(shadowRoot);
      assert.equal(shadowRoot.querySelectorAll('style[data-turboai-sb="1"]').length, 1);

      const svg = card.element.querySelector('svg');
      assert.ok(svg, 'Card must contain a rendered SVG');
      assert.ok(svg.classList.contains('scratchblocks-style-scratch3'));
      const dumped = serializeSvgText(svg);
      assert.match(dumped, /sb3-events/);
      assert.match(dumped, /sb3-motion/);
      assert.ok(card.element.querySelector('.ta-sb-example-badge'), 'Must display Visual Example badge');

      // Sanitizer strips dangerous nodes/handlers without stripping safe Scratch SVG
      const badScript = doc.createElementNS('http://www.w3.org/2000/svg', 'script');
      badScript.textContent = 'alert(1)';
      svg.appendChild(badScript);
      svg.setAttribute('onload', 'alert(2)');
      sanitizeScratchblocksSvg(svg);
      assert.equal(svg.querySelector('script'), null);
      assert.equal(svg.getAttribute('onload'), null);
    });
  });

  // Test SB-B: Nested loops and conditionals
  await test('Test SB-B: renders nested forever + if conditionals visually', () => {
    const { doc, mockWindow, serializeSvgText } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });

    const code = [
      'when green flag clicked',
      'forever',
      '  if <key [right arrow v] pressed?> then',
      '    change x by (10)',
      '  end',
      '  if <key [left arrow v] pressed?> then',
      '    change x by (-10)',
      '  end',
      'end'
    ].join('\n');

    const res = renderer.render(code);
    assert.equal(res.ok, true);
    assert.equal(res.scriptCount, 1);
    assert.ok(res.blockCount >= 7);
    const dumped = serializeSvgText(res.svg);
    assert.match(dumped, /sb3-control/);
    assert.match(dumped, /sb3-sensing/);
    assert.match(dumped, /sb3-motion/);
  });

  // Test SB-C: Boolean reporters, numeric inputs, dropdowns, and comments
  await test('Test SB-C: supports boolean reporters, numeric inputs, dropdowns, and comments', () => {
    const { doc, mockWindow, serializeSvgText } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });

    const code = [
      'when [space v] key pressed // launch jump',
      'if <<mouse down?> and <(y position) < (120)>> then',
      '  change y by (15)',
      'end'
    ].join('\n');

    const res = renderer.render(code);
    assert.equal(res.ok, true);
    const dumped = serializeSvgText(res.svg);
    assert.match(dumped, /sb3-comment/);
    assert.match(dumped, /sb3-operators/);
    assert.match(dumped, /sb3-literal-dropdown/);
    assert.match(dumped, /sb3-literal-number/);
  });

  // Test SB-D: Multiple scripts in one response (inside one block and across blocks)
  await test('Test SB-D: renders multiple independent scripts inside one block and across one message', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });

    const multiInOne = renderer.render('when green flag clicked\nshow\n\nwhen [space v] key pressed\nhide');
    assert.equal(multiInOne.ok, true);
    assert.equal(multiInOne.scriptCount, 2);

    await withMockDocument(doc, () => {
      const md = [
        'Script 1:',
        '```scratchblocks',
        'when green flag clicked',
        'show',
        '```',
        'Script 2:',
        '```scratch',
        'when [space v] key pressed',
        'hide',
        '```'
      ].join('\n');

      const rendered = renderMarkdown(md, { scratchblocksRenderer: renderer });
      const cards = rendered.querySelectorAll('.ta-sb-card');
      const svgs = rendered.querySelectorAll('svg');
      assert.equal(cards.length, 2);
      assert.equal(svgs.length, 2);
    });
  });

  // Test SB-E: Invalid or unsupported syntax fallback
  await test('Test SB-E: invalid or unrecognized syntax falls back cleanly to readable text', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });

    const badEmpty = renderer.render('   \n  ');
    assert.equal(badEmpty.ok, false);
    assert.match(badEmpty.fallbackReason, /Empty/i);

    const badJs = renderer.render('const total = items.reduce((a, b) => a + b, 0);\nreturn total;');
    assert.equal(badJs.ok, false);
    assert.equal(badJs.svg, null);
    assert.match(badJs.fallbackReason, /Unrecognized/i);

    await withMockDocument(doc, () => {
      const card = renderer.createBlockElement('const total = 42;', { containerWidth: 340 });
      assert.equal(card.ok, false);
      assert.equal(card.fallback, true);
      assert.equal(card.element.querySelector('svg'), null);
      assert.match(card.element.querySelector('code').textContent, /const total = 42;/);
    });

    // Parser throw resilience
    const throwingRenderer = new ScratchblocksRenderer({
      engine: {
        parse() {
          throw new Error('Simulated parser boom');
        },
        newView() {}
      }
    });
    const threw = throwingRenderer.render('when green flag clicked');
    assert.equal(threw.ok, false);
    assert.match(threw.fallbackReason, /Simulated parser boom/);
  });

  // Test SB-F: Ordinary Markdown and ordinary code blocks remain unaffected
  await test('Test SB-F: ordinary Markdown and non-Scratch code blocks preserve Copy buttons and are not parsed as blocks', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });
    assert.equal(isScratchblocksLanguage('javascript'), false);
    assert.equal(isScratchblocksLanguage('text'), false);
    assert.equal(isScratchblocksLanguage('scratchblocks'), true);

    await withMockDocument(doc, () => {
      const md = [
        '# Movement Guide',
        '',
        'Use **delta time** with `Math.max` and [Docs](https://turbowarp.org).',
        '',
        '```javascript',
        'const speed = 10;',
        '```',
        '',
        '```text',
        'event_whenflagclicked',
        '```'
      ].join('\n');

      const rendered = renderMarkdown(md, { scratchblocksRenderer: renderer });
      assert.equal(renderer.getStats().parseCount, 0, 'Ordinary code blocks must never trigger scratchblocks.parse');
      assert.equal(rendered.querySelectorAll('.ta-code-block').length, 2);
      assert.equal(rendered.querySelectorAll('.ta-code-copy').length, 2);
      assert.equal(rendered.querySelectorAll('.ta-sb-card').length, 0);
      assert.equal(rendered.querySelectorAll('h1').length, 1);
      assert.equal(rendered.querySelectorAll('strong').length, 1);
      assert.equal(rendered.querySelectorAll('a').length, 1);
    });
  });

  // Test SB-G: Streaming updates do not trigger excessive repeated rendering
  await test('Test SB-G: incremental streaming defers open Scratchblocks and avoids re-rendering completed SVGs', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    const providers = new ProviderRegistry([new OpenAIProvider()]);
    const assistant = new AssistantEngine({ settings, providers, events });

    await withMockDocument(doc, async () => {
      const shadowRoot = doc.createElement('shadow-root');
      const chatView = new ChatView({
        assistant,
        settings,
        providers,
        events,
        scratchblocksRenderer: renderer,
        shadowRoot,
        onOpenSettings: () => {}
      });

      const msgId = 'stream_sb_msg';
      events.emit('chat:message', { id: msgId, role: 'assistant', content: '', status: 'streaming', timestamp: Date.now(), meta: {} });

      // Phase 1: open fence streaming in 4 chunks -> 0 parses!
      const openParts = [
        'Here is how:\n\n```scratchblocks\n',
        'when green flag clicked\n',
        'forever\n',
        '  move (10) steps\n'
      ];
      let acc = '';
      for (const part of openParts) {
        acc += part;
        chatView._pendingStreamContent.set(msgId, acc);
        chatView._flushPendingStreamRenders();
      }
      assert.equal(renderer.getStats().parseCount, 0, 'Incomplete streaming fence must NOT invoke scratchblocks.parse');

      // Phase 2: fence closes -> renders ONCE
      acc += 'end\n```\n\n';
      chatView._pendingStreamContent.set(msgId, acc);
      chatView._flushPendingStreamRenders();
      assert.equal(renderer.getStats().parseCount, 1);
      assert.equal(renderer.getStats().renderCount, 1);

      const entry = chatView._messageNodes.get(msgId);
      const firstSvgElement = entry.renderedBlocks.find((rb) => rb.element.querySelector('svg'))?.element.querySelector('svg');
      assert.ok(firstSvgElement);

      // Phase 3: 30 trailing explanation chunks + finalization -> SVG DOM node reused, parseCount stays 1!
      for (let i = 0; i < 30; i += 1) {
        acc += `word${i} `;
        chatView._pendingStreamContent.set(msgId, acc);
        chatView._flushPendingStreamRenders();
      }
      events.emit('chat:stream-end', {
        message: { id: msgId, role: 'assistant', content: acc, status: 'complete', timestamp: Date.now(), meta: {} },
        stopped: false
      });

      assert.equal(renderer.getStats().parseCount, 1, 'Trailing text must NOT re-parse completed Scratchblocks');
      assert.equal(renderer.getStats().renderCount, 1, 'Trailing text must NOT re-render completed Scratchblocks');
      const finalSvg = entry.renderedBlocks.find((rb) => rb.element.querySelector('svg'))?.element.querySelector('svg');
      assert.equal(finalSvg, firstSvgElement, 'Existing SVG DOM element must be preserved across reconciliation');

      chatView.destroy();
    });
  });

  // Test SB-H: Cache reuse, bounded LRU eviction, and invalidation on option changes
  await test('Test SB-H: LRU cache reuses SVG clones, evicts oldest entries, and invalidates on option change', () => {
    const { mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({
      engine: initScratchblocks(mockWindow),
      maxCacheEntries: 3
    });

    const a1 = renderer.render('when green flag clicked\nmove (10) steps');
    const a2 = renderer.render('when green flag clicked\nmove (10) steps');
    assert.equal(a1.cached, false);
    assert.equal(a2.cached, true);
    assert.notEqual(a1.svg, a2.svg, 'Cache hit must return a cloned SVG node, not share mutable DOM');
    assert.equal(renderer.getStats().hits, 1);
    assert.equal(renderer.getStats().parseCount, 1);

    // Fill bounded cache beyond maxCacheEntries=3 -> evicts oldest
    renderer.render('when [space v] key pressed\nshow');
    renderer.render('when [up arrow v] key pressed\nhide');
    renderer.render('when [down arrow v] key pressed\nnext costume');
    assert.equal(renderer.getStats().cacheSize, 3);
    assert.equal(renderer.getStats().evictions, 1);

    // Option change invalidates cache
    renderer.setOptions({ scale: 0.9 });
    assert.equal(renderer.getStats().cacheSize, 0);
    assert.equal(renderer.getStats().invalidations, 1);
    const afterOpt = renderer.render('when [down arrow v] key pressed\nnext costume');
    assert.equal(afterOpt.cached, false);
  });

  // Test SB-I: Large input handling
  await test('Test SB-I: enforces character, line, and block count limits with graceful text fallback', () => {
    const { mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({
      engine: initScratchblocks(mockWindow),
      limits: { maxChars: 200, maxLines: 10, maxScripts: 3, maxBlocks: 6 }
    });

    const tooManyChars = renderer.render(`when green flag clicked\n${'move (10) steps\n'.repeat(20)}`);
    assert.equal(tooManyChars.ok, false);
    assert.match(tooManyChars.fallbackReason, /limit/i);
    assert.equal(renderer.getStats().renderCount, 0);

    const tooManyBlocks = renderer.render(
      [
        'when green flag clicked',
        'move (1) steps',
        'move (2) steps',
        'move (3) steps',
        'move (4) steps',
        'move (5) steps',
        'move (6) steps'
      ].join('\n')
    );
    assert.equal(tooManyBlocks.ok, false);
    assert.match(tooManyBlocks.fallbackReason, /block limit/i);
    assert.equal(renderer.getStats().renderCount, 0);
  });

  // Test SB-J: SVG/DOM cleanup after message removal and clearHistory/destroy
  await test('Test SB-J: cleans up SVG DOM nodes and block controllers on remove, clear, and destroy', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    const providers = new ProviderRegistry([new OpenAIProvider()]);
    const assistant = new AssistantEngine({ settings, providers, events });

    await withMockDocument(doc, () => {
      const chatView = new ChatView({
        assistant,
        settings,
        providers,
        events,
        scratchblocksRenderer: renderer,
        shadowRoot: doc.createElement('shadow-root'),
        onOpenSettings: () => {}
      });

      events.emit('chat:message', {
        id: 'cleanup_msg',
        role: 'assistant',
        content: '```scratchblocks\nwhen green flag clicked\nshow\n```',
        status: 'complete',
        timestamp: Date.now(),
        meta: {}
      });

      const entry = chatView._messageNodes.get('cleanup_msg');
      const sbCtrl = entry.renderedBlocks.find((rb) => rb.controller)?.controller;
      const viewport = entry.element ? null : entry.renderedBlocks[0].element.querySelector('.ta-sb-viewport');
      assert.ok(sbCtrl && viewport && viewport.querySelector('svg'));

      events.emit('chat:message-removed', { id: 'cleanup_msg' });
      assert.equal(viewport.querySelector('svg'), null, 'destroy() must detach SVG children from viewport');
      assert.equal(chatView._messageNodes.size, 0);

      // Re-add and verify clearHistory cleans up
      events.emit('chat:message', {
        id: 'cleanup_msg_2',
        role: 'assistant',
        content: '```scratchblocks\nwhen green flag clicked\nhide\n```',
        status: 'complete',
        timestamp: Date.now(),
        meta: {}
      });
      const entry2 = chatView._messageNodes.get('cleanup_msg_2');
      const viewport2 = entry2.renderedBlocks[0].element.querySelector('.ta-sb-viewport');
      assert.ok(viewport2.querySelector('svg'));
      assistant.clearHistory();
      assert.equal(viewport2.querySelector('svg'), null);

      chatView.destroy();
    });
  });

  // Test SB-K: Resizing the chat interface updates SVG display size without re-parsing
  await test('Test SB-K: chat resize updates SVG responsive dimensions without re-parsing or re-rendering', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });
    const storage = new StorageService(createMemoryStorage());
    const events = new EventBus();
    const settings = new SettingsManager({ storage, events });
    const providers = new ProviderRegistry([new OpenAIProvider()]);
    const assistant = new AssistantEngine({ settings, providers, events });

    const sizedNarrow = computeResponsiveSvgSize({ intrinsicWidth: 380, intrinsicHeight: 120, containerWidth: 320 });
    assert.ok(sizedNarrow.displayWidth < 380);
    assert.ok(sizedNarrow.scaleFactor >= 0.72);

    const sizedWide = computeResponsiveSvgSize({ intrinsicWidth: 380, intrinsicHeight: 120, containerWidth: 620 });
    assert.equal(sizedWide.displayWidth, 380);
    assert.equal(sizedWide.needsScroll, false);

    await withMockDocument(doc, () => {
      const chatView = new ChatView({
        assistant,
        settings,
        providers,
        events,
        scratchblocksRenderer: renderer,
        shadowRoot: doc.createElement('shadow-root'),
        onOpenSettings: () => {}
      });

      events.emit('chat:message', {
        id: 'resize_msg',
        role: 'assistant',
        content: '```scratchblocks\nwhen green flag clicked\nsay [Hello Scratch world! This is a moderately wide block for resize testing!] for (2) seconds\n```',
        status: 'complete',
        timestamp: Date.now(),
        meta: {}
      });

      const beforeStats = renderer.getStats();
      assert.equal(beforeStats.parseCount, 1);

      const svg = chatView._messageNodes.get('resize_msg').renderedBlocks[0].element.querySelector('svg');
      chatView.handleContainerResize(260);
      const narrowW = Number.parseFloat(svg.style.width);
      chatView.handleContainerResize(760);
      const wideW = Number.parseFloat(svg.style.width);

      assert.ok(wideW >= narrowW, `Expected wideW (${wideW}) >= narrowW (${narrowW})`);
      assert.equal(renderer.getStats().parseCount, 1, 'Resize must NOT re-parse Scratchblocks');
      assert.equal(renderer.getStats().renderCount, 1, 'Resize must NOT re-render Scratchblocks SVG');
      chatView.destroy();
    });
  });

  // Test SB-L: Strict separation between visual Scratchblocks examples and workspace verification
  await test('Test SB-L: visual Scratchblocks examples remain strictly separate from verified live workspace state', async () => {
    const { doc, mockWindow } = createMockDomEnvironment();
    const renderer = new ScratchblocksRenderer({ engine: initScratchblocks(mockWindow) });
    const { events, settings, workspace, registry: toolRegistry } = createWorkspaceStack({ useBlockly: true });
    settings.setApiKey('sk-visual-sep', 'openai');
    settings.setSelectedModel('gpt-4o', 'openai');

    // Actual workspace has broken script (change x attached to if.next instead of if.SUBSTACK)
    const flag = await workspace.createBlock({ opcode: 'event_whenflagclicked' });
    const ifBlk = await workspace.createBlock({
      opcode: 'control_if',
      parentBlockId: flag.blockId,
      connectionType: 'next'
    });
    await workspace.createBlock({
      opcode: 'motion_changexby',
      inputs: { DX: -10 },
      parentBlockId: ifBlk.blockId,
      connectionType: 'next'
    });

    let round = 0;
    const mock = createMockFetch([
      {
        match: (url) => url.endsWith('/v1/chat/completions'),
        respond: () => {
          round += 1;
          if (round === 1) {
            const verifyArgs = JSON.stringify({
              rootBlockId: flag.blockId,
              script: [
                { opcode: 'event_whenflagclicked' },
                { opcode: 'control_if', statements: { SUBSTACK: [{ opcode: 'motion_changexby', inputs: { DX: -10 } }] } }
              ]
            });
            return {
              stream: createSSEStream([
                `data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"v_sep","function":{"name":"verify_script","arguments":${JSON.stringify(verifyArgs)}}}]}}]}\n\n`,
                'data: [DONE]\n\n'
              ])
            };
          }
          return {
            stream: createSSEStream([
              'data: {"choices":[{"delta":{"content":"Here is a visual example of the goal:\\n\\n```scratchblocks\\nwhen green flag clicked\\nif <key [left arrow v] pressed?> then\\n  change x by (-10)\\nend\\n```\\n\\nWorkspace check done."},"finish_reason":"stop"}]}\n\n',
              'data: [DONE]\n\n'
            ])
          };
        }
      }
    ]);

    const providers = new ProviderRegistry([new OpenAIProvider({ fetchFn: mock.fn })]);
    const engine = new AssistantEngine({ settings, providers, events, toolRegistry });

    const reply = await engine.sendMessage('Check and illustrate.');
    // Visual example in markdown does NOT trick workspaceReport into claiming verified=true
    assert.equal(reply.meta.workspaceReport.status, 'verification_failed');
    assert.equal(reply.meta.workspaceReport.verified, false);
    assert.match(reply.content, /\[SUBSTACK\]: \(empty\)/);

    // Rendering the reply shows the Visual Example Scratchblocks card alongside the ```text workspace snapshot
    await withMockDocument(doc, () => {
      const rendered = renderMarkdown(reply.content, { scratchblocksRenderer: renderer });
      const sbCard = rendered.querySelector('.ta-sb-card');
      const codeBlock = rendered.querySelector('.ta-code-block');
      assert.ok(sbCard && sbCard.querySelector('svg'), 'Visual example renders as Scratchblocks SVG card');
      assert.equal(sbCard.querySelector('.ta-sb-example-badge').textContent, 'Visual Example');
      assert.ok(codeBlock && codeBlock.querySelector('.ta-code-lang').textContent === 'text', 'Verified workspace report stays distinct text code block');
    });
  });

  console.log(`\nAll ${passed} verification tests passed.`);
}

run().catch((err) => {
  console.error('\nVerification failed:', err);
  process.exit(1);
});
