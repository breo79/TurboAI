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
import { ScratchKnowledge } from '../src/features/scratch-knowledge.js';
import { WorkspaceToolRegistry } from '../src/features/tools.js';
import { WorkspaceController } from '../src/features/workspace.js';
import { GeminiProvider } from '../src/providers/gemini.js';
import { OpenAIProvider } from '../src/providers/openai.js';
import { OpenRouterProvider } from '../src/providers/openrouter.js';
import { ProviderRegistry } from '../src/providers/provider.js';
import { attachKeyboardIsolation } from '../src/ui/interface.js';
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

  function makeConn(sourceBlock, kind, check = null, inputName = null) {
    return {
      sourceBlock_: sourceBlock,
      kind,
      check_: check,
      inputName,
      targetConnection: null,
      getSourceBlock: () => sourceBlock,
      targetBlock: () => sourceBlock && connTarget(conn),
      canConnectWithReason_(other) {
        if (!other) return 1;
        if (other.sourceBlock_ === sourceBlock) return 2;
        if (kind === 'next' && other.kind !== 'prev') return 3;
        if (kind === 'statement' && other.kind !== 'prev') return 3;
        if (kind === 'value' && other.kind !== 'output') return 3;
        return 0;
      },
      connect(other) {
        if (conn.targetConnection) {
          const prevTarget = conn.targetConnection;
          prevTarget.targetConnection = null;
          conn.targetConnection = null;
        }
        if (other.targetConnection) {
          other.targetConnection.targetConnection = null;
        }
        conn.targetConnection = other;
        other.targetConnection = conn;
        syncBlockToVm(sourceBlock);
        syncBlockToVm(other.sourceBlock_);
      }
    };
    function connTarget(c) {
      return c.targetConnection ? c.targetConnection.sourceBlock_ : null;
    }
    var conn = {
      sourceBlock_: sourceBlock,
      kind,
      check_: check,
      inputName,
      targetConnection: null,
      getSourceBlock: () => sourceBlock,
      targetBlock: () => (conn.targetConnection ? conn.targetConnection.sourceBlock_ : null),
      canConnectWithReason_(other) {
        if (!other) return 1;
        if (other.sourceBlock_ === sourceBlock) return 2;
        if (kind === 'next' && other.kind !== 'prev') return 3;
        if (kind === 'statement' && other.kind !== 'prev') return 3;
        if (kind === 'value' && other.kind !== 'output') return 3;
        return 0;
      },
      connect(other) {
        if (conn.targetConnection && conn.targetConnection !== other) {
          conn.targetConnection.targetConnection = null;
        }
        if (other.targetConnection && other.targetConnection !== conn) {
          other.targetConnection.targetConnection = null;
        }
        conn.targetConnection = other;
        other.targetConnection = conn;
        syncAllToVm();
      }
    };
  }

  function buildConn(sourceBlock, kind, check = null, inputName = null) {
    const conn = {
      sourceBlock_: sourceBlock,
      kind,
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
        return 0;
      },
      connect(other) {
        if (conn.targetConnection && conn.targetConnection !== other) {
          conn.targetConnection.targetConnection = null;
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
        fieldRow: [{ name, value_: defaultValue, getValue() { return this.value_; } }]
      });
    };

    if (opcode === 'event_whenflagclicked') {
      block.nextConnection = buildConn(block, 'next');
    } else if (opcode === 'control_forever') {
      block.previousConnection = buildConn(block, 'prev');
      block.inputList.push({
        name: 'SUBSTACK',
        type: 3,
        fieldRow: [],
        connection: buildConn(block, 'statement', null, 'SUBSTACK')
      });
    } else if (opcode === 'control_if') {
      block.previousConnection = buildConn(block, 'prev');
      block.nextConnection = buildConn(block, 'next');
      block.inputList.push({
        name: 'CONDITION',
        type: 1,
        fieldRow: [],
        connection: buildConn(block, 'value', ['Boolean'], 'CONDITION')
      });
      block.inputList.push({
        name: 'SUBSTACK',
        type: 3,
        fieldRow: [],
        connection: buildConn(block, 'statement', null, 'SUBSTACK')
      });
    } else if (opcode === 'motion_turnleft' || opcode === 'motion_turnright' || opcode === 'motion_movesteps') {
      const inpName = opcode === 'motion_movesteps' ? 'STEPS' : 'DEGREES';
      block.previousConnection = buildConn(block, 'prev');
      block.nextConnection = buildConn(block, 'next');
      block.inputList.push({
        name: inpName,
        type: 1,
        fieldRow: [],
        connection: buildConn(block, 'value', null, inpName)
      });
    } else if (opcode === 'motion_setrotationstyle') {
      block.previousConnection = buildConn(block, 'prev');
      block.nextConnection = buildConn(block, 'next');
      addFieldRow('STYLE', 'left-right');
    } else if (opcode === 'math_number') {
      block.outputConnection = buildConn(block, 'output', ['Number']);
      addFieldRow('NUM', '15');
    } else if (opcode === 'motion_xposition') {
      block.outputConnection = buildConn(block, 'output', ['Number']);
    } else if (opcode === 'sensing_mousedown') {
      block.outputConnection = buildConn(block, 'output', ['Boolean']);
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

  const flyoutWorkspace = {
    getTopBlocks: () => [flyoutFlag, flyoutForever, flyoutTurnLeft]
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

  const ScratchBlocks = {
    Blocks: {
      event_whenflagclicked: {},
      control_forever: {},
      control_if: {},
      motion_turnleft: {},
      motion_turnright: {},
      motion_movesteps: {},
      motion_setrotationstyle: {},
      motion_xposition: {},
      sensing_mousedown: {},
      math_number: {}
    },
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
      'inspect_block'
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
          assert.ok(Array.isArray(payload.tools) && payload.tools.length === 9);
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

  console.log(`\nAll ${passed} verification tests passed.`);
}

run().catch((err) => {
  console.error('\nVerification failed:', err);
  process.exit(1);
});
