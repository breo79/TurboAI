/**
 * Structured internal AI tool interface for Scratch workspace inspection and
 * validated block manipulation. Prevents arbitrary JS execution and enforces
 * Teacher Mode read-only rules at both tool discovery and tool execution time.
 */

const TOOL_DEFINITIONS = [
  {
    name: 'discover_blocks',
    mutating: false,
    description:
      'Discover registered Scratch/TurboWarp block opcodes, shapes, fields, inputs, and default shadow info. Use before creating unfamiliar blocks.',
    parameters: {
      type: 'object',
      properties: {
        opcode: {
          type: 'string',
          description: 'Optional exact opcode to inspect in full detail (e.g., "motion_turnleft").'
        },
        category: {
          type: 'string',
          description: 'Optional category filter: events, motion, looks, sound, control, sensing, operators, variables, lists, procedures.'
        },
        search: {
          type: 'string',
          description: 'Optional keyword filter (e.g., "turn", "forever", "flag").'
        },
        limit: {
          type: 'number',
          description: 'Maximum number of blocks to list (default 25).'
        }
      }
    }
  },
  {
    name: 'inspect_workspace',
    mutating: false,
    description:
      'Inspect all targets and top-level scripts in the current TurboWarp project or a named sprite/Stage.',
    parameters: {
      type: 'object',
      properties: {
        targetName: {
          type: 'string',
          description: 'Optional sprite or Stage name. Defaults to the currently active target.'
        }
      }
    }
  },
  {
    name: 'inspect_script',
    mutating: false,
    description:
      'Inspect a complete script tree and human-readable summary starting from a top-level rootBlockId.',
    parameters: {
      type: 'object',
      properties: {
        rootBlockId: { type: 'string', description: 'The root block ID of the script.' },
        targetName: { type: 'string', description: 'Optional sprite or Stage name.' }
      },
      required: ['rootBlockId']
    }
  },
  {
    name: 'inspect_block',
    mutating: false,
    description: 'Inspect a single block by ID, including its fields, inputs, shadows, and connections.',
    parameters: {
      type: 'object',
      properties: {
        blockId: { type: 'string', description: 'The block ID to inspect.' },
        targetName: { type: 'string', description: 'Optional sprite or Stage name.' }
      },
      required: ['blockId']
    }
  },
  {
    name: 'create_block',
    mutating: true,
    description:
      'Create a Scratch block with validated opcode, optional fields/literal inputs, and optional connection to an existing parentBlockId.',
    parameters: {
      type: 'object',
      properties: {
        opcode: { type: 'string', description: 'Valid Scratch block opcode (e.g., "event_whenflagclicked").' },
        fields: {
          type: 'object',
          description: 'Optional map of fieldName -> string value.'
        },
        inputs: {
          type: 'object',
          description: 'Optional map of literal value inputName -> number/string (e.g., {"DEGREES": 45}).'
        },
        parentBlockId: {
          type: 'string',
          description: 'Optional existing block ID to connect this new block under.'
        },
        connectionType: {
          type: 'string',
          enum: ['next', 'statement', 'value', 'boolean'],
          description: 'How to connect to parentBlockId (default "next"). Use "statement" for C-block SUBSTACK.'
        },
        inputName: {
          type: 'string',
          description: 'Input name on parentBlockId when connectionType is "statement", "value", or "boolean".'
        },
        x: { type: 'number', description: 'Optional X coordinate for a top-level block.' },
        y: { type: 'number', description: 'Optional Y coordinate for a top-level block.' },
        targetName: { type: 'string', description: 'Optional sprite or Stage name.' }
      },
      required: ['opcode']
    }
  },
  {
    name: 'set_block_field',
    mutating: true,
    description: 'Change a dropdown or field value on an existing block.',
    parameters: {
      type: 'object',
      properties: {
        blockId: { type: 'string' },
        fieldName: { type: 'string' },
        value: { type: 'string' },
        targetName: { type: 'string' }
      },
      required: ['blockId', 'fieldName', 'value']
    }
  },
  {
    name: 'set_block_input',
    mutating: true,
    description:
      'Set a literal value on an existing block input (updating its shadow block) or attach a reporter/boolean/statement childBlockId.',
    parameters: {
      type: 'object',
      properties: {
        blockId: { type: 'string' },
        inputName: { type: 'string' },
        value: { description: 'Literal number, string, or color for the shadow input.' },
        childBlockId: { type: 'string', description: 'Existing reporter/boolean/stack block ID to attach.' },
        targetName: { type: 'string' }
      },
      required: ['blockId', 'inputName']
    }
  },
  {
    name: 'connect_blocks',
    mutating: true,
    description:
      'Connect an existing childBlockId to parentBlockId as a next stack block, statement body (SUBSTACK), or value/boolean input.',
    parameters: {
      type: 'object',
      properties: {
        parentBlockId: { type: 'string' },
        childBlockId: { type: 'string' },
        connectionType: {
          type: 'string',
          enum: ['next', 'statement', 'value', 'boolean']
        },
        inputName: { type: 'string' },
        targetName: { type: 'string' }
      },
      required: ['parentBlockId', 'childBlockId', 'connectionType']
    }
  },
  {
    name: 'delete_block',
    mutating: true,
    description:
      'Delete a block from the workspace. Set deleteSubtree=false (default) to heal/preserve surrounding connected blocks, or true to delete the block and all blocks attached below/inside it.',
    parameters: {
      type: 'object',
      properties: {
        blockId: { type: 'string' },
        deleteSubtree: { type: 'boolean' },
        targetName: { type: 'string' }
      },
      required: ['blockId']
    }
  }
];

export class WorkspaceToolRegistry {
  constructor({ knowledge, workspace, settings = null } = {}) {
    this._knowledge = knowledge;
    this._workspace = workspace;
    this._settings = settings;
    this._defsByName = new Map(TOOL_DEFINITIONS.map((t) => [t.name, t]));
  }

  getToolsForAssistant() {
    const teacherMode = Boolean(this._settings?.isTeacherMode?.());
    return TOOL_DEFINITIONS.filter((t) => !(teacherMode && t.mutating)).map((t) => ({
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }));
  }

  async executeTool(name, rawArgs = {}) {
    const def = this._defsByName.get(name);
    if (!def) {
      return { ok: false, error: `Unknown workspace tool: "${name}".` };
    }

    if (def.mutating && this._settings?.isTeacherMode?.()) {
      return {
        ok: false,
        blockedByTeacherMode: true,
        error: `Tool "${name}" is blocked because Teacher Mode is enabled (strictly read-only).`
      };
    }

    const args = rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs) ? rawArgs : {};
    const required = def.parameters?.required || [];
    for (const reqKey of required) {
      if (args[reqKey] === undefined || args[reqKey] === null || args[reqKey] === '') {
        return { ok: false, error: `Tool "${name}" requires argument "${reqKey}".` };
      }
    }

    try {
      switch (name) {
        case 'discover_blocks': {
          if (args.opcode) {
            const block = this._knowledge.discoverBlock(String(args.opcode));
            if (!block) {
              return { ok: false, error: `Block opcode "${args.opcode}" was not found.` };
            }
            return { ok: true, block };
          }
          const blocks = this._knowledge.listBlocks({
            category: args.category || '',
            search: args.search || '',
            limit: Number.isFinite(Number(args.limit)) ? Number(args.limit) : 25
          });
          return { ok: true, count: blocks.length, blocks };
        }
        case 'inspect_workspace':
          return await this._workspace.inspectWorkspace(args);
        case 'inspect_script':
          return await this._workspace.inspectScript(args);
        case 'inspect_block':
          return await this._workspace.inspectBlock(args);
        case 'create_block':
          return await this._workspace.createBlock(args);
        case 'set_block_field':
          return await this._workspace.setBlockField(args);
        case 'set_block_input':
          return await this._workspace.setBlockInput(args);
        case 'connect_blocks':
          return await this._workspace.connectBlocks(args);
        case 'delete_block':
          return await this._workspace.deleteBlock(args);
        default:
          return { ok: false, error: `Unhandled tool "${name}".` };
      }
    } catch (err) {
      return {
        ok: false,
        error: err?.message || `Unexpected error executing "${name}".`
      };
    }
  }
}
