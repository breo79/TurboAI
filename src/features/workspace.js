import { generateId } from '../core/utils.js';

const BLOCKLY_VALUE_INPUT = 1;
const BLOCKLY_STATEMENT_INPUT = 3;

function getTargetName(target) {
  if (!target) return 'Unknown';
  if (typeof target.getName === 'function') return target.getName();
  return target.sprite?.name || 'Unnamed';
}

function getShadowPrimaryField(shadowBlock) {
  if (!shadowBlock) return null;
  if (shadowBlock.fields && typeof shadowBlock.fields === 'object') {
    const keys = Object.keys(shadowBlock.fields);
    if (keys.length > 0) return keys[0];
  }
  if (Array.isArray(shadowBlock.inputList)) {
    for (const inp of shadowBlock.inputList) {
      if (!Array.isArray(inp?.fieldRow)) continue;
      for (const f of inp.fieldRow) {
        if (f?.name) return f.name;
      }
    }
  }
  return null;
}

function summarizeBlockNode(node, indent = 0) {
  if (!node) return [];
  const pad = '  '.repeat(indent);
  const lines = [];
  const inputParts = [];

  for (const [inpName, inp] of Object.entries(node.inputs || {})) {
    if (inp.type === 'statement') continue;
    if (inp.block) {
      if (inp.block.shadow && inp.block.fields) {
        const vals = Object.values(inp.block.fields);
        inputParts.push(`${inpName}=${vals.join(',')}`);
      } else {
        const nested = summarizeBlockNode(inp.block, 0)[0] || inp.block.opcode;
        inputParts.push(`${inpName}=(${nested.trim()})`);
      }
    } else if (inp.shadow?.fields) {
      const vals = Object.values(inp.shadow.fields);
      inputParts.push(`${inpName}=${vals.join(',')}`);
    }
  }

  const fieldParts = Object.entries(node.fields || {}).map(([k, v]) => `${k}=${v}`);
  const metaParts = [...fieldParts, ...inputParts];
  lines.push(`${pad}${node.opcode}${metaParts.length ? ` (${metaParts.join(', ')})` : ''}`);

  for (const [inpName, inp] of Object.entries(node.inputs || {})) {
    if (inp.type === 'statement' && inp.block) {
      lines.push(`${pad}  [${inpName}]`);
      lines.push(...summarizeBlockNode(inp.block, indent + 2));
    }
  }

  if (node.next) {
    lines.push(...summarizeBlockNode(node.next, indent));
  }
  return lines;
}

/**
 * Dual-backend Scratch/TurboWarp workspace controller.
 * - Read-only inspection works in all modes (including Teacher Mode).
 * - Mutations enforce Teacher Mode read-only restrictions at the mutation layer,
 *   use live Blockly workspace APIs when available (flushing events to VM),
 *   and fall back cleanly to VM target.blocks when Blockly is inactive.
 */
export class WorkspaceController {
  constructor({ knowledge, settings = null, getVm = () => globalThis.Scratch?.vm || null } = {}) {
    this._knowledge = knowledge;
    this._settings = settings;
    this._getVm = getVm;
  }

  _resolveTarget(targetName = '') {
    const vm = this._getVm?.();
    if (!vm || !vm.runtime || !Array.isArray(vm.runtime.targets)) {
      return { vm: null, target: null, error: 'Scratch VM is unavailable.' };
    }

    const originals = vm.runtime.targets.filter((t) => t && t.isOriginal !== false);
    if (originals.length === 0) {
      return { vm, target: null, error: 'No targets exist in the current project.' };
    }

    if (targetName && String(targetName).trim()) {
      const wanted = String(targetName).trim();
      const found = originals.find((t) => getTargetName(t) === wanted);
      if (!found) {
        return {
          vm,
          target: null,
          error: `Target "${wanted}" was not found. Available targets: ${originals.map(getTargetName).join(', ')}`
        };
      }
      return { vm, target: found, error: null };
    }

    const active = vm.editingTarget || originals.find((t) => !t.isStage) || originals[0];
    return { vm, target: active, error: null };
  }

  async _resolveBackend(targetName = '') {
    const { vm, target, error } = this._resolveTarget(targetName);
    if (error && (vm || targetName)) {
      return { mode: 'none', Blockly: null, workspace: null, vm, target: null, error };
    }

    const Blockly = await this._knowledge.resolveBlockly();
    const ws = Blockly?.getMainWorkspace?.() || null;

    const activeTarget = vm?.editingTarget || null;
    const targetMatchesActive = !target || !activeTarget || target === activeTarget;

    if (ws && targetMatchesActive && typeof ws.newBlock === 'function') {
      return { mode: 'blockly', Blockly, workspace: ws, vm, target, error: null };
    }

    if (!target || !target.blocks) {
      return { mode: 'none', Blockly, workspace: null, vm, target: null, error: error || 'Workspace is unavailable.' };
    }

    return { mode: 'vm', Blockly: null, workspace: null, vm, target, error: null };
  }

  _assertCanMutate(action) {
    if (this._settings?.isTeacherMode?.()) {
      return {
        allowed: false,
        blockedByTeacherMode: true,
        error: `Cannot ${action}: Teacher Mode is enabled (workspace is strictly read-only).`
      };
    }
    return { allowed: true };
  }

  _flushEvents(backend) {
    if (backend.mode === 'blockly') {
      try {
        backend.Blockly?.Events?.fireNow_?.();
      } catch {
        // Ignore if Blockly mock omits fireNow_
      }
    } else if (backend.mode === 'vm') {
      try {
        backend.target?.blocks?.resetCache?.();
        backend.vm?.emitWorkspaceUpdate?.();
        backend.vm?.runtime?.emitProjectChanged?.();
      } catch {
        // Ignore optional runtime hooks
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Read-only inspection (allowed in Teacher Mode)
  // ---------------------------------------------------------------------------

  _serializeVmBlock(blocksMap, blockId, visited = new Set()) {
    const block = blocksMap[blockId];
    if (!block || visited.has(blockId)) return null;
    visited.add(blockId);

    const def = this._knowledge.discoverBlock(block.opcode);
    const fields = {};
    for (const [fName, fObj] of Object.entries(block.fields || {})) {
      fields[fName] = fObj?.value !== undefined ? fObj.value : fObj;
    }

    const inputs = {};
    for (const [iName, inp] of Object.entries(block.inputs || {})) {
      const defInput = def?.inputs?.find((i) => i.name === iName);
      const type = defInput?.type || (iName.startsWith('SUBSTACK') ? 'statement' : 'value');
      const attachedId = inp?.block || null;
      const shadowId = inp?.shadow || null;

      let serializedBlock = null;
      if (attachedId && attachedId !== shadowId) {
        serializedBlock = this._serializeVmBlock(blocksMap, attachedId, new Set(visited));
      }

      let serializedShadow = null;
      if (shadowId && blocksMap[shadowId]) {
        const sBlock = blocksMap[shadowId];
        const sFields = {};
        for (const [sf, sv] of Object.entries(sBlock.fields || {})) {
          sFields[sf] = sv?.value !== undefined ? sv.value : sv;
        }
        serializedShadow = { id: shadowId, opcode: sBlock.opcode, fields: sFields };
      }

      inputs[iName] = {
        type,
        blockId: attachedId && attachedId !== shadowId ? attachedId : null,
        block: serializedBlock,
        shadowId,
        shadow: serializedShadow
      };
    }

    return {
      id: block.id || blockId,
      opcode: block.opcode,
      shape: def?.shape || 'command',
      shadow: Boolean(block.shadow),
      topLevel: Boolean(block.topLevel),
      parentId: block.parent || null,
      nextId: block.next || null,
      x: Number.isFinite(block.x) ? block.x : null,
      y: Number.isFinite(block.y) ? block.y : null,
      fields,
      inputs,
      next: block.next ? this._serializeVmBlock(blocksMap, block.next, visited) : null
    };
  }

  _serializeBlocklyBlock(block, visited = new Set()) {
    if (!block || visited.has(block.id)) return null;
    visited.add(block.id);

    const def = this._knowledge.discoverBlock(block.type);
    const fields = {};
    const inputs = {};

    for (const inp of block.inputList || []) {
      if (Array.isArray(inp.fieldRow)) {
        for (const field of inp.fieldRow) {
          if (field?.name) {
            fields[field.name] = typeof field.getValue === 'function' ? field.getValue() : field.value_;
          }
        }
      }
      if (!inp?.name) continue;
      if (inp.type === BLOCKLY_STATEMENT_INPUT || inp.type === BLOCKLY_VALUE_INPUT) {
        const type =
          inp.type === BLOCKLY_STATEMENT_INPUT
            ? 'statement'
            : def?.inputs?.find((i) => i.name === inp.name)?.type || 'value';
        const target = inp.connection?.targetBlock?.() || null;

        let serializedBlock = null;
        let serializedShadow = null;
        if (target) {
          if (target.isShadow?.()) {
            const sFields = {};
            for (const sInp of target.inputList || []) {
              for (const sf of sInp.fieldRow || []) {
                if (sf?.name) {
                  sFields[sf.name] = typeof sf.getValue === 'function' ? sf.getValue() : sf.value_;
                }
              }
            }
            serializedShadow = { id: target.id, opcode: target.type, fields: sFields };
          } else {
            serializedBlock = this._serializeBlocklyBlock(target, new Set(visited));
          }
        }

        inputs[inp.name] = {
          type,
          blockId: serializedBlock ? serializedBlock.id : null,
          block: serializedBlock,
          shadowId: serializedShadow ? serializedShadow.id : null,
          shadow: serializedShadow
        };
      }
    }

    const parent = block.getParent?.() || null;
    const next = block.getNextBlock?.() || null;
    const xy = block.getRelativeToSurfaceXY?.() || null;

    return {
      id: block.id,
      opcode: block.type,
      shape: def?.shape || 'command',
      shadow: Boolean(block.isShadow?.()),
      topLevel: !parent,
      parentId: parent?.id || null,
      nextId: next?.id || null,
      x: xy && Number.isFinite(xy.x) ? xy.x : null,
      y: xy && Number.isFinite(xy.y) ? xy.y : null,
      fields,
      inputs,
      next: next ? this._serializeBlocklyBlock(next, visited) : null
    };
  }

  _countTreeBlocks(node, seen = new Set()) {
    if (!node || seen.has(node.id)) return 0;
    seen.add(node.id);
    let count = 1;
    for (const inp of Object.values(node.inputs || {})) {
      if (inp.block) count += this._countTreeBlocks(inp.block, seen);
    }
    if (node.next) count += this._countTreeBlocks(node.next, seen);
    return count;
  }

  async inspectWorkspace({ targetName = '' } = {}) {
    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') {
      return { ok: false, error: backend.error };
    }

    const originals = backend.vm
      ? backend.vm.runtime.targets.filter((t) => t && t.isOriginal !== false)
      : [];

    const targets = originals.map((t) => ({
      name: getTargetName(t),
      isStage: Boolean(t.isStage),
      isActive: t === backend.vm.editingTarget,
      blockCount: Object.keys(t.blocks?._blocks || {}).length
    }));

    const scripts = [];
    let nonShadowCount = 0;

    if (backend.mode === 'blockly') {
      const topBlocks = backend.workspace.getTopBlocks?.(true) || [];
      const allBlocks = backend.workspace.getAllBlocks?.(false) || [];
      nonShadowCount = allBlocks.filter((b) => !b.isShadow?.()).length;

      for (const top of topBlocks) {
        if (top.isShadow?.()) continue;
        const tree = this._serializeBlocklyBlock(top);
        scripts.push({
          rootBlockId: tree.id,
          opcode: tree.opcode,
          x: tree.x,
          y: tree.y,
          blockCount: this._countTreeBlocks(tree),
          summary: summarizeBlockNode(tree).join('\n')
        });
      }
    } else {
      const blocksMap = backend.target.blocks._blocks || {};
      const topIds = Array.isArray(backend.target.blocks._scripts)
        ? backend.target.blocks._scripts
        : Object.keys(blocksMap).filter((id) => blocksMap[id]?.topLevel && !blocksMap[id]?.shadow);

      nonShadowCount = Object.values(blocksMap).filter((b) => b && !b.shadow).length;
      for (const rootId of topIds) {
        const tree = this._serializeVmBlock(blocksMap, rootId);
        if (!tree || tree.shadow) continue;
        scripts.push({
          rootBlockId: tree.id,
          opcode: tree.opcode,
          x: tree.x,
          y: tree.y,
          blockCount: this._countTreeBlocks(tree),
          summary: summarizeBlockNode(tree).join('\n')
        });
      }
    }

    return {
      ok: true,
      backend: backend.mode,
      target: backend.target ? getTargetName(backend.target) : 'Active Workspace',
      activeTarget: backend.vm?.editingTarget ? getTargetName(backend.vm.editingTarget) : null,
      targets,
      scriptCount: scripts.length,
      blockCount: nonShadowCount,
      scripts
    };
  }

  async inspectBlock({ blockId, targetName = '' } = {}) {
    if (!blockId || typeof blockId !== 'string') {
      return { ok: false, error: 'blockId is required.' };
    }
    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') {
      return { ok: false, error: backend.error };
    }

    if (backend.mode === 'blockly') {
      const block = backend.workspace.getBlockById?.(blockId);
      if (!block) {
        return { ok: false, error: `Block "${blockId}" not found in active workspace.` };
      }
      return { ok: true, backend: 'blockly', block: this._serializeBlocklyBlock(block) };
    }

    const blocksMap = backend.target.blocks._blocks || {};
    if (!blocksMap[blockId]) {
      return { ok: false, error: `Block "${blockId}" not found in target "${getTargetName(backend.target)}".` };
    }
    return { ok: true, backend: 'vm', block: this._serializeVmBlock(blocksMap, blockId) };
  }

  async inspectScript({ rootBlockId, targetName = '' } = {}) {
    if (!rootBlockId || typeof rootBlockId !== 'string') {
      return { ok: false, error: 'rootBlockId is required.' };
    }
    const res = await this.inspectBlock({ blockId: rootBlockId, targetName });
    if (!res.ok) return res;

    return {
      ok: true,
      backend: res.backend,
      rootBlockId,
      blockCount: this._countTreeBlocks(res.block),
      summary: summarizeBlockNode(res.block).join('\n'),
      tree: res.block
    };
  }

  // ---------------------------------------------------------------------------
  // Guarded workspace mutations (strictly blocked when Teacher Mode is ON)
  // ---------------------------------------------------------------------------

  _findNonOverlappingPosition(backend) {
    let maxY = 40;
    const x = 60;

    if (backend.mode === 'blockly') {
      const topBlocks = backend.workspace.getTopBlocks?.(false) || [];
      for (const b of topBlocks) {
        if (b.isShadow?.()) continue;
        const xy = b.getRelativeToSurfaceXY?.();
        if (xy && Number.isFinite(xy.y)) {
          maxY = Math.max(maxY, xy.y + 140);
        }
      }
    } else if (backend.mode === 'vm') {
      const blocksMap = backend.target.blocks._blocks || {};
      for (const b of Object.values(blocksMap)) {
        if (b?.topLevel && !b.shadow && Number.isFinite(b.y)) {
          maxY = Math.max(maxY, b.y + 140);
        }
      }
    }

    return { x, y: maxY };
  }

  _validateConnection(parentDef, childDef, connectionType, inputName) {
    if (connectionType === 'next') {
      if (!parentDef.hasNext) {
        return `Block "${parentDef.opcode}" has no next connection (hat/cap/forever blocks cannot have blocks attached below them).`;
      }
      if (!childDef.hasPrevious) {
        return `Block "${childDef.opcode}" has no previous connection (hat/reporter/boolean blocks cannot be attached below another block).`;
      }
      return null;
    }

    if (connectionType === 'statement') {
      const targetInput =
        inputName ||
        parentDef.inputs.find((i) => i.type === 'statement')?.name ||
        'SUBSTACK';
      const inpDef = parentDef.inputs.find((i) => i.name === targetInput);
      if (!inpDef || inpDef.type !== 'statement') {
        return `Block "${parentDef.opcode}" has no statement input named "${targetInput}".`;
      }
      if (!childDef.hasPrevious) {
        return `Block "${childDef.opcode}" has no previous connection and cannot be placed inside statement input "${targetInput}".`;
      }
      return null;
    }

    if (connectionType === 'value' || connectionType === 'boolean') {
      if (!inputName) {
        return 'inputName is required when connecting to a value or boolean input.';
      }
      const inpDef = parentDef.inputs.find((i) => i.name === inputName);
      if (!inpDef || inpDef.type === 'statement') {
        return `Block "${parentDef.opcode}" has no value/boolean input named "${inputName}".`;
      }
      if (!childDef.hasOutput) {
        return `Block "${childDef.opcode}" has no output connection and cannot fit inside input "${inputName}".`;
      }
      if (inpDef.type === 'boolean' && childDef.outputType !== 'Boolean') {
        return `Input "${inputName}" expects a Boolean block, but "${childDef.opcode}" outputs "${childDef.outputType || 'Value'}".`;
      }
      return null;
    }

    return `Unsupported connectionType "${connectionType}". Expected "next", "statement", "value", or "boolean".`;
  }

  _attachBlocklyShadowsAndValues(backend, block, def, inputValues = {}) {
    for (const inpDef of def.inputs) {
      if (inpDef.type === 'statement') continue;
      const inputObj = block.getInput?.(inpDef.name);
      if (!inputObj?.connection) continue;

      const hasOverride = Object.prototype.hasOwnProperty.call(inputValues, inpDef.name);
      const shadowSpec = inpDef.shadow;
      if (!shadowSpec) continue;

      let shadowBlock = inputObj.connection.targetBlock?.();
      if (!shadowBlock) {
        shadowBlock = backend.workspace.newBlock(shadowSpec.opcode);
        shadowBlock.setShadow?.(true);
        shadowBlock.initSvg?.();
        shadowBlock.render?.();
        inputObj.connection.connect(shadowBlock.outputConnection);
      }

      const fieldName = shadowSpec.field || getShadowPrimaryField(shadowBlock);
      const nextVal = hasOverride ? String(inputValues[inpDef.name]) : shadowSpec.defaultValue;
      if (fieldName && nextVal !== undefined) {
        shadowBlock.setFieldValue?.(nextVal, fieldName);
      }
    }
  }

  _createVmShadowBlock(targetBlocks, parentId, inpDef, overrideValue) {
    const shadowSpec = inpDef.shadow;
    if (!shadowSpec) return null;

    const shadowDef = this._knowledge.discoverBlock(shadowSpec.opcode);
    const shadowId = generateId('blk');
    const fieldName = shadowSpec.field || Object.keys(shadowDef?.fields || {})[0] || 'NUM';
    const val = overrideValue !== undefined ? String(overrideValue) : String(shadowSpec.defaultValue ?? '');

    targetBlocks.createBlock({
      id: shadowId,
      opcode: shadowSpec.opcode,
      inputs: {},
      fields: {
        [fieldName]: { name: fieldName, value: val }
      },
      next: null,
      topLevel: false,
      parent: parentId,
      shadow: true
    });

    return shadowId;
  }

  async createBlock({
    opcode,
    fields = {},
    inputs = {},
    x,
    y,
    parentBlockId = null,
    connectionType = 'next',
    inputName = '',
    targetName = ''
  } = {}) {
    const guard = this._assertCanMutate('create block');
    if (!guard.allowed) return { ok: false, ...guard };

    const def = this._knowledge.discoverBlock(opcode);
    if (!def) {
      return { ok: false, error: `Unknown or unsupported Scratch block opcode: "${opcode}".` };
    }
    if (def.shape === 'shadow') {
      return { ok: false, error: `Block "${opcode}" is an internal shadow block; set parent inputs directly instead.` };
    }

    for (const fName of Object.keys(fields || {})) {
      if (!Object.prototype.hasOwnProperty.call(def.fields, fName)) {
        return { ok: false, error: `Block "${opcode}" has no field named "${fName}".` };
      }
    }
    for (const iName of Object.keys(inputs || {})) {
      if (!def.inputs.some((i) => i.name === iName)) {
        return { ok: false, error: `Block "${opcode}" has no input named "${iName}".` };
      }
    }

    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') {
      return { ok: false, error: backend.error };
    }

    const pos =
      Number.isFinite(x) && Number.isFinite(y)
        ? { x: Number(x), y: Number(y) }
        : this._findNonOverlappingPosition(backend);

    let createdId = null;

    if (backend.mode === 'blockly') {
      backend.Blockly?.Events?.setGroup?.(true);
      try {
        const block = backend.workspace.newBlock(def.opcode);
        createdId = block.id;
        block.initSvg?.();
        this._attachBlocklyShadowsAndValues(backend, block, def, inputs || {});

        for (const [fName, fVal] of Object.entries(fields || {})) {
          block.setFieldValue?.(String(fVal), fName);
        }

        if (!parentBlockId) {
          block.moveBy?.(pos.x, pos.y);
        }
        block.render?.();
      } finally {
        backend.Blockly?.Events?.setGroup?.(false);
      }
    } else {
      createdId = generateId('blk');
      const vmFields = {};
      for (const [fName, fMeta] of Object.entries(def.fields)) {
        const val = Object.prototype.hasOwnProperty.call(fields || {}, fName)
          ? String(fields[fName])
          : String(fMeta.defaultValue ?? '');
        vmFields[fName] = { name: fName, value: val };
      }

      const vmInputs = {};
      for (const inpDef of def.inputs) {
        if (inpDef.type === 'statement') {
          vmInputs[inpDef.name] = { name: inpDef.name, block: null, shadow: null };
        } else {
          const override = Object.prototype.hasOwnProperty.call(inputs || {}, inpDef.name)
            ? inputs[inpDef.name]
            : undefined;
          const shadowId = this._createVmShadowBlock(backend.target.blocks, createdId, inpDef, override);
          vmInputs[inpDef.name] = {
            name: inpDef.name,
            block: shadowId,
            shadow: shadowId
          };
        }
      }

      backend.target.blocks.createBlock({
        id: createdId,
        opcode: def.opcode,
        inputs: vmInputs,
        fields: vmFields,
        next: null,
        topLevel: !parentBlockId,
        parent: null,
        shadow: false,
        x: parentBlockId ? undefined : pos.x,
        y: parentBlockId ? undefined : pos.y
      });
    }

    this._flushEvents(backend);

    if (parentBlockId) {
      const connRes = await this.connectBlocks({
        parentBlockId,
        childBlockId: createdId,
        connectionType,
        inputName,
        targetName
      });
      if (!connRes.ok) {
        await this.deleteBlock({ blockId: createdId, deleteSubtree: true, targetName });
        return connRes;
      }
    }

    const verified = await this.inspectBlock({ blockId: createdId, targetName });
    if (!verified.ok) {
      return { ok: false, error: `Block creation could not be verified: ${verified.error}` };
    }

    return {
      ok: true,
      blockId: createdId,
      block: verified.block
    };
  }

  async setBlockField({ blockId, fieldName, value, targetName = '' } = {}) {
    const guard = this._assertCanMutate('edit block field');
    if (!guard.allowed) return { ok: false, ...guard };

    if (!blockId || !fieldName) {
      return { ok: false, error: 'blockId and fieldName are required.' };
    }

    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') return { ok: false, error: backend.error };

    if (backend.mode === 'blockly') {
      const block = backend.workspace.getBlockById?.(blockId);
      if (!block) return { ok: false, error: `Block "${blockId}" not found.` };
      const field = block.getField?.(fieldName);
      if (!field) {
        return { ok: false, error: `Block "${block.type}" has no field "${fieldName}".` };
      }
      backend.Blockly?.Events?.setGroup?.(true);
      try {
        block.setFieldValue(String(value), fieldName);
      } finally {
        backend.Blockly?.Events?.setGroup?.(false);
      }
    } else {
      const block = backend.target.blocks._blocks?.[blockId];
      if (!block) return { ok: false, error: `Block "${blockId}" not found.` };
      if (!block.fields?.[fieldName]) {
        return { ok: false, error: `Block "${block.opcode}" has no field "${fieldName}".` };
      }
      backend.target.blocks.changeBlock({
        id: blockId,
        element: 'field',
        name: fieldName,
        value: String(value)
      });
    }

    this._flushEvents(backend);
    const verified = await this.inspectBlock({ blockId, targetName });
    return {
      ok: true,
      blockId,
      fieldName,
      value: verified.block?.fields?.[fieldName],
      block: verified.block
    };
  }

  async setBlockInput({ blockId, inputName, value, childBlockId = null, targetName = '' } = {}) {
    const guard = this._assertCanMutate('set block input');
    if (!guard.allowed) return { ok: false, ...guard };

    if (!blockId || !inputName) {
      return { ok: false, error: 'blockId and inputName are required.' };
    }

    if (childBlockId) {
      const existing = await this.inspectBlock({ blockId, targetName });
      if (!existing.ok) return existing;
      const def = this._knowledge.discoverBlock(existing.block.opcode);
      const inpDef = def?.inputs?.find((i) => i.name === inputName);
      if (!inpDef) {
        return { ok: false, error: `Block "${existing.block.opcode}" has no input "${inputName}".` };
      }
      return this.connectBlocks({
        parentBlockId: blockId,
        childBlockId,
        connectionType: inpDef.type,
        inputName,
        targetName
      });
    }

    if (value === undefined || value === null) {
      return { ok: false, error: 'Either a literal value or childBlockId must be provided.' };
    }

    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') return { ok: false, error: backend.error };

    if (backend.mode === 'blockly') {
      const block = backend.workspace.getBlockById?.(blockId);
      if (!block) return { ok: false, error: `Block "${blockId}" not found.` };
      const inputObj = block.getInput?.(inputName);
      if (!inputObj?.connection) {
        return { ok: false, error: `Block "${block.type}" has no input "${inputName}".` };
      }
      if (inputObj.type === BLOCKLY_STATEMENT_INPUT) {
        return { ok: false, error: `Input "${inputName}" is a statement input; pass childBlockId instead of a literal value.` };
      }

      const def = this._knowledge.discoverBlock(block.type);
      const inpDef = def?.inputs?.find((i) => i.name === inputName);
      if (inpDef?.type === 'boolean') {
        return { ok: false, error: `Input "${inputName}" is a boolean input; connect a boolean reporter block.` };
      }

      backend.Blockly?.Events?.setGroup?.(true);
      try {
        let target = inputObj.connection.targetBlock?.();
        if (target && !target.isShadow?.()) {
          target.unplug?.(false);
          target = inputObj.connection.targetBlock?.();
        }
        if (!target && inpDef?.shadow) {
          target = backend.workspace.newBlock(inpDef.shadow.opcode);
          target.setShadow?.(true);
          target.initSvg?.();
          inputObj.connection.connect(target.outputConnection);
        }
        const fieldName = inpDef?.shadow?.field || getShadowPrimaryField(target);
        if (!target || !fieldName) {
          return { ok: false, error: `Input "${inputName}" does not hold a literal shadow field.` };
        }
        target.setFieldValue?.(String(value), fieldName);
        target.render?.();
      } finally {
        backend.Blockly?.Events?.setGroup?.(false);
      }
    } else {
      const blocksMap = backend.target.blocks._blocks || {};
      const block = blocksMap[blockId];
      if (!block) return { ok: false, error: `Block "${blockId}" not found.` };
      const def = this._knowledge.discoverBlock(block.opcode);
      const inpDef = def?.inputs?.find((i) => i.name === inputName);
      if (!inpDef) {
        return { ok: false, error: `Block "${block.opcode}" has no input "${inputName}".` };
      }
      if (inpDef.type !== 'value') {
        return { ok: false, error: `Input "${inputName}" is type "${inpDef.type}" and requires a connected block.` };
      }

      let shadowId = block.inputs?.[inputName]?.shadow || null;
      if (!shadowId || !blocksMap[shadowId]) {
        shadowId = this._createVmShadowBlock(backend.target.blocks, blockId, inpDef, value);
        if (!shadowId) {
          return { ok: false, error: `Input "${inputName}" has no editable shadow block.` };
        }
      }

      if (block.inputs[inputName].block && block.inputs[inputName].block !== shadowId) {
        backend.target.blocks.moveBlock({
          id: block.inputs[inputName].block,
          oldParent: blockId,
          oldInput: inputName
        });
      }
      block.inputs[inputName].block = shadowId;
      block.inputs[inputName].shadow = shadowId;

      const shadowBlock = blocksMap[shadowId];
      const fieldName = inpDef.shadow?.field || getShadowPrimaryField(shadowBlock);
      backend.target.blocks.changeBlock({
        id: shadowId,
        element: 'field',
        name: fieldName,
        value: String(value)
      });
    }

    this._flushEvents(backend);
    const verified = await this.inspectBlock({ blockId, targetName });
    return {
      ok: true,
      blockId,
      inputName,
      input: verified.block?.inputs?.[inputName],
      block: verified.block
    };
  }

  async connectBlocks({
    parentBlockId,
    childBlockId,
    connectionType = 'next',
    inputName = '',
    targetName = ''
  } = {}) {
    const guard = this._assertCanMutate('connect blocks');
    if (!guard.allowed) return { ok: false, ...guard };

    if (!parentBlockId || !childBlockId) {
      return { ok: false, error: 'parentBlockId and childBlockId are required.' };
    }
    if (parentBlockId === childBlockId) {
      return { ok: false, error: 'Cannot connect a block to itself.' };
    }

    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') return { ok: false, error: backend.error };

    if (backend.mode === 'blockly') {
      const parent = backend.workspace.getBlockById?.(parentBlockId);
      const child = backend.workspace.getBlockById?.(childBlockId);
      if (!parent) return { ok: false, error: `Parent block "${parentBlockId}" not found.` };
      if (!child) return { ok: false, error: `Child block "${childBlockId}" not found.` };

      const parentDef = this._knowledge.discoverBlock(parent.type);
      const childDef = this._knowledge.discoverBlock(child.type);
      if (parentDef && childDef) {
        const reason = this._validateConnection(parentDef, childDef, connectionType, inputName);
        if (reason) return { ok: false, error: reason };
      }

      let parentConn = null;
      let childConn = null;
      let resolvedInputName = inputName;

      if (connectionType === 'next') {
        parentConn = parent.nextConnection;
        childConn = child.previousConnection;
      } else if (connectionType === 'statement') {
        if (!resolvedInputName && parentDef) {
          resolvedInputName = parentDef.inputs.find((i) => i.type === 'statement')?.name || 'SUBSTACK';
        }
        parentConn = parent.getInput?.(resolvedInputName)?.connection || null;
        childConn = child.previousConnection;
      } else if (connectionType === 'value' || connectionType === 'boolean') {
        parentConn = parent.getInput?.(resolvedInputName)?.connection || null;
        childConn = child.outputConnection;
      }

      if (!parentConn || !childConn) {
        return { ok: false, error: `Incompatible ${connectionType} connection between "${parent.type}" and "${child.type}".` };
      }

      if (typeof parentConn.canConnectWithReason_ === 'function') {
        const code = parentConn.canConnectWithReason_(childConn);
        if (code !== 0) {
          return { ok: false, error: `ScratchBlocks rejected connection (reason code ${code}).` };
        }
      }

      backend.Blockly?.Events?.setGroup?.(true);
      try {
        if (child.getParent?.()) {
          child.unplug?.(false);
        }
        parentConn.connect(childConn);
      } finally {
        backend.Blockly?.Events?.setGroup?.(false);
      }
    } else {
      const blocksMap = backend.target.blocks._blocks || {};
      const parent = blocksMap[parentBlockId];
      const child = blocksMap[childBlockId];
      if (!parent) return { ok: false, error: `Parent block "${parentBlockId}" not found.` };
      if (!child) return { ok: false, error: `Child block "${childBlockId}" not found.` };

      const parentDef = this._knowledge.discoverBlock(parent.opcode);
      const childDef = this._knowledge.discoverBlock(child.opcode);
      if (!parentDef || !childDef) {
        return { ok: false, error: 'Cannot validate unknown block opcodes for connection.' };
      }

      const reason = this._validateConnection(parentDef, childDef, connectionType, inputName);
      if (reason) return { ok: false, error: reason };

      let resolvedInputName = inputName;
      if (connectionType === 'statement' && !resolvedInputName) {
        resolvedInputName = parentDef.inputs.find((i) => i.type === 'statement')?.name || 'SUBSTACK';
      }

      // Detach child from any previous parent first
      const oldParent = child.parent || undefined;
      let oldInput;
      if (oldParent && blocksMap[oldParent]) {
        for (const [k, v] of Object.entries(blocksMap[oldParent].inputs || {})) {
          if (v?.block === childBlockId) {
            oldInput = k;
            break;
          }
        }
      }

      backend.target.blocks.moveBlock({
        id: childBlockId,
        oldParent,
        oldInput,
        newParent: parentBlockId,
        newInput: connectionType === 'next' ? undefined : resolvedInputName
      });
    }

    this._flushEvents(backend);
    const verifiedParent = await this.inspectBlock({ blockId: parentBlockId, targetName });
    const verifiedChild = await this.inspectBlock({ blockId: childBlockId, targetName });

    if (verifiedChild.block?.parentId !== parentBlockId) {
      return { ok: false, error: 'Connection did not persist after verification.' };
    }

    return {
      ok: true,
      parentBlockId,
      childBlockId,
      connectionType,
      parent: verifiedParent.block,
      child: verifiedChild.block
    };
  }

  async deleteBlock({ blockId, deleteSubtree = false, targetName = '' } = {}) {
    const guard = this._assertCanMutate('delete block');
    if (!guard.allowed) return { ok: false, ...guard };

    if (!blockId || typeof blockId !== 'string') {
      return { ok: false, error: 'blockId is required.' };
    }

    const backend = await this._resolveBackend(targetName);
    if (backend.mode === 'none') return { ok: false, error: backend.error };

    if (backend.mode === 'blockly') {
      const block = backend.workspace.getBlockById?.(blockId);
      if (!block) return { ok: false, error: `Block "${blockId}" not found.` };
      if (block.isShadow?.()) {
        return { ok: false, error: 'Cannot directly delete a shadow block.' };
      }

      backend.Blockly?.Events?.setGroup?.(true);
      try {
        block.dispose(!deleteSubtree);
      } finally {
        backend.Blockly?.Events?.setGroup?.(false);
      }
    } else {
      const blocksMap = backend.target.blocks._blocks || {};
      const block = blocksMap[blockId];
      if (!block) return { ok: false, error: `Block "${blockId}" not found.` };
      if (block.shadow) {
        return { ok: false, error: 'Cannot directly delete a shadow block.' };
      }

      if (!deleteSubtree) {
        // Heal stack: reconnect `next` block to `parent` before deleting single block
        const nextId = block.next;
        const parentId = block.parent;
        if (nextId && blocksMap[nextId]) {
          let parentInput;
          if (parentId && blocksMap[parentId]) {
            for (const [k, v] of Object.entries(blocksMap[parentId].inputs || {})) {
              if (v?.block === blockId) {
                parentInput = k;
                break;
              }
            }
          }
          backend.target.blocks.moveBlock({
            id: nextId,
            oldParent: blockId,
            newParent: parentId || undefined,
            newInput: parentInput,
            newCoordinate: !parentId && Number.isFinite(block.x) && Number.isFinite(block.y)
              ? { x: block.x, y: block.y }
              : undefined
          });
        } else if (parentId && blocksMap[parentId]) {
          let parentInput;
          for (const [k, v] of Object.entries(blocksMap[parentId].inputs || {})) {
            if (v?.block === blockId) {
              parentInput = k;
              break;
            }
          }
          backend.target.blocks.moveBlock({
            id: blockId,
            oldParent: parentId,
            oldInput: parentInput
          });
        }
        block.next = null;
      }

      backend.target.blocks.deleteBlock(blockId);
    }

    this._flushEvents(backend);

    const check = await this.inspectBlock({ blockId, targetName });
    if (check.ok) {
      return { ok: false, error: `Failed to verify deletion of block "${blockId}".` };
    }

    return {
      ok: true,
      deletedBlockId: blockId,
      deleteSubtree: Boolean(deleteSubtree)
    };
  }
}
