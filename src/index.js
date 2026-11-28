import { AssistantEngine } from './core/assistant.js';
import { EventBus } from './core/events.js';
import { SettingsManager } from './core/settings.js';
import { StorageService } from './core/storage.js';
import { MCPManager } from './features/mcp.js';
import { ProjectInspector } from './features/project.js';
import { ScratchKnowledge } from './features/scratch-knowledge.js';
import { ScratchblocksRenderer } from './features/scratchblocks.js';
import { ScriptPlanner } from './features/script-planner.js';
import { ScriptRepairer } from './features/script-repair.js';
import { ScriptVerifier } from './features/script-verifier.js';
import { WorkspaceToolRegistry } from './features/tools.js';
import { WorkspaceController } from './features/workspace.js';
import { GeminiProvider } from './providers/gemini.js';
import { OpenAIProvider } from './providers/openai.js';
import { OpenRouterProvider } from './providers/openrouter.js';
import { ProviderRegistry } from './providers/provider.js';
import { TurboAIInterface } from './ui/interface.js';

const Scratch = globalThis.Scratch;

if (!Scratch || !Scratch.extensions) {
  throw new Error('TurboAI must be loaded inside a Scratch / TurboWarp runtime.');
}

if (!Scratch.extensions.unsandboxed) {
  throw new Error(
    'TurboAI must be loaded as an unsandboxed TurboWarp extension (network access and Shadow DOM UI require unsandboxed mode).'
  );
}

const events = new EventBus();
const storage = new StorageService();
const settings = new SettingsManager({ storage, events });

const providers = new ProviderRegistry([
  new OpenAIProvider(),
  new OpenRouterProvider(),
  new GeminiProvider()
]);

const projectInspector = new ProjectInspector({
  getVm: () => Scratch.vm || null
});

const scratchKnowledge = new ScratchKnowledge({
  getBlockly: () => globalThis.ScratchBlocks || Scratch.gui?.getBlockly?.() || null,
  getVm: () => Scratch.vm || null
});

const workspaceController = new WorkspaceController({
  knowledge: scratchKnowledge,
  settings,
  getVm: () => Scratch.vm || null
});

const scriptVerifier = new ScriptVerifier({
  knowledge: scratchKnowledge,
  workspace: workspaceController
});

const scriptRepairer = new ScriptRepairer({
  knowledge: scratchKnowledge,
  workspace: workspaceController,
  verifier: scriptVerifier,
  settings
});

const scriptPlanner = new ScriptPlanner({
  knowledge: scratchKnowledge,
  workspace: workspaceController,
  verifier: scriptVerifier,
  repairer: scriptRepairer,
  settings
});

const toolRegistry = new WorkspaceToolRegistry({
  knowledge: scratchKnowledge,
  workspace: workspaceController,
  settings,
  verifier: scriptVerifier,
  repairer: scriptRepairer,
  planner: scriptPlanner
});

const mcpManager = new MCPManager({ events, settings });

const assistant = new AssistantEngine({
  settings,
  providers,
  events,
  projectInspector,
  toolRegistry
});

const scratchblocksRenderer = new ScratchblocksRenderer();

const ui = new TurboAIInterface({
  assistant,
  settings,
  providers,
  projectInspector,
  events,
  storage,
  scratchblocksRenderer
});

// Mount the isolated Shadow DOM launcher when running in a browser document.
ui.mount();

/**
 * TurboWarp / Scratch extension definition.
 */
class TurboAIExtension {
  getInfo() {
    return {
      id: 'turboai',
      name: 'TurboAI',
      color1: '#FF4C4C',
      color2: '#E03E3E',
      color3: '#C23030',
      blocks: [
        {
          opcode: 'openAssistant',
          blockType: Scratch.BlockType.COMMAND,
          text: 'open TurboAI assistant'
        },
        {
          opcode: 'openSettings',
          blockType: Scratch.BlockType.COMMAND,
          text: 'open TurboAI settings'
        },
        {
          opcode: 'closeAssistant',
          blockType: Scratch.BlockType.COMMAND,
          text: 'close TurboAI assistant'
        },
        '---',
        {
          opcode: 'askAssistant',
          blockType: Scratch.BlockType.REPORTER,
          text: 'ask TurboAI [PROMPT]',
          arguments: {
            PROMPT: {
              type: Scratch.ArgumentType.STRING,
              defaultValue: 'How can I make my sprite jump smoothly?'
            }
          }
        },
        {
          opcode: 'clearConversation',
          blockType: Scratch.BlockType.COMMAND,
          text: 'clear TurboAI conversation'
        },
        '---',
        {
          opcode: 'isTeacherMode',
          blockType: Scratch.BlockType.BOOLEAN,
          text: 'Teacher Mode enabled?'
        },
        {
          opcode: 'getActiveProvider',
          blockType: Scratch.BlockType.REPORTER,
          text: 'active AI provider'
        },
        {
          opcode: 'getActiveModel',
          blockType: Scratch.BlockType.REPORTER,
          text: 'active AI model'
        }
      ]
    };
  }

  openAssistant() {
    ui.open('chat');
  }

  openSettings() {
    ui.open('settings');
  }

  closeAssistant() {
    ui.close();
  }

  async askAssistant(args) {
    const prompt = args?.PROMPT === undefined ? '' : String(args.PROMPT).trim();
    if (!prompt) return '';

    try {
      const result = await assistant.sendMessage(prompt);
      return result?.content || '';
    } catch (err) {
      return `Error: ${err?.message || 'Unable to contact TurboAI'}`;
    }
  }

  clearConversation() {
    assistant.clearHistory();
  }

  isTeacherMode() {
    return settings.isTeacherMode();
  }

  getActiveProvider() {
    return settings.getActiveProvider();
  }

  getActiveModel() {
    return settings.getSelectedModel();
  }
}

const extensionInstance = new TurboAIExtension();
Scratch.extensions.register(extensionInstance);

if (typeof __TURBOAI_DEV__ !== 'undefined' && __TURBOAI_DEV__) {
  globalThis.__TURBOAI_DEBUG__ = {
    version: typeof __TURBOAI_VERSION__ !== 'undefined' ? __TURBOAI_VERSION__ : 'dev',
    events,
    storage,
    settings,
    providers,
    projectInspector,
    scratchKnowledge,
    scratchblocksRenderer,
    workspaceController,
    scriptPlanner,
    scriptVerifier,
    scriptRepairer,
    toolRegistry,
    mcpManager,
    assistant,
    ui,
    extension: extensionInstance
  };
}
