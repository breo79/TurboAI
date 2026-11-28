/**
 * Dependency-aware Scratch script construction planner & executor.
 * Normalizes a declarative script tree into validated blocks, fields,
 * value/boolean inputs, and statement stacks, executes creations in topological
 * order using actual returned block IDs, and requires post-execution
 * workspace verification (with optional controlled repair).
 */

function isBlockSpec(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && typeof value.opcode === 'string');
}

function formatPlanNodeLines(node, nodesByRef, indent = 0, seen = new Set()) {
  if (!node || seen.has(node.ref)) return [];
  seen.add(node.ref);
  const pad = '  '.repeat(indent);
  const metaParts = [];

  for (const [fName, fVal] of Object.entries(node.fields || {})) {
    metaParts.push(`${fName}=${fVal}`);
  }
  for (const [iName, iVal] of Object.entries(node.literalInputs || {})) {
    metaParts.push(`${iName}=${iVal}`);
  }
  for (const [slotName, childRef] of Object.entries(node.expectedChildrenBySlot || {})) {
    const child = nodesByRef[childRef];
    if (!child || child.expectedConnectionType === 'statement') continue;
    const inline = formatPlanNodeLines(child, nodesByRef, 0, new Set(seen))[0] || child.opcode;
    metaParts.push(`${slotName}=(${inline.trim()})`);
  }

  const lines = [`${pad}${node.opcode}${metaParts.length ? ` (${metaParts.join(', ')})` : ''}`];

  for (const [slotName, childRef] of Object.entries(node.expectedChildrenBySlot || {})) {
    const child = nodesByRef[childRef];
    if (!child || child.expectedConnectionType !== 'statement') continue;
    lines.push(`${pad}  [${slotName}]:`);
    lines.push(...formatPlanNodeLines(child, nodesByRef, indent + 2, seen));
  }

  if (node.expectedNextRef && nodesByRef[node.expectedNextRef]) {
    lines.push(...formatPlanNodeLines(nodesByRef[node.expectedNextRef], nodesByRef, indent, seen));
  }

  return lines;
}

export function formatPlanSummary(plan) {
  if (!plan?.rootRef || !plan?.nodesByRef?.[plan.rootRef]) return '';
  return formatPlanNodeLines(plan.nodesByRef[plan.rootRef], plan.nodesByRef, 0).join('\n');
}

/**
 * Validate and flatten a declarative script plan into a normalized DAG/tree
 * before any workspace mutation occurs.
 */
export function normalizeScriptPlan(rawPlan, knowledge) {
  if (!knowledge || typeof knowledge.discoverBlock !== 'function') {
    return { ok: false, error: 'ScratchKnowledge instance is required to normalize a script plan.' };
  }

  let stackSpec = null;
  let targetName = '';
  let x;
  let y;

  if (Array.isArray(rawPlan)) {
    stackSpec = rawPlan;
  } else if (rawPlan && typeof rawPlan === 'object') {
    targetName = typeof rawPlan.targetName === 'string' ? rawPlan.targetName.trim() : '';
    x = Number.isFinite(rawPlan.x) ? Number(rawPlan.x) : undefined;
    y = Number.isFinite(rawPlan.y) ? Number(rawPlan.y) : undefined;

    if (Array.isArray(rawPlan.script)) {
      stackSpec = rawPlan.script;
    } else if (isBlockSpec(rawPlan.script)) {
      stackSpec = [rawPlan.script];
    } else if (Array.isArray(rawPlan.blocks)) {
      stackSpec = rawPlan.blocks;
    } else if (isBlockSpec(rawPlan)) {
      stackSpec = [rawPlan];
    }
  }

  if (!Array.isArray(stackSpec) || stackSpec.length === 0) {
    return {
      ok: false,
      error: 'Script plan must provide a non-empty "script" array (or root block specification).'
    };
  }

  const nodes = [];
  const nodesByRef = Object.create(null);
  const connections = [];
  let seq = 0;

  const nextAutoRef = () => {
    let candidate = `n${++seq}`;
    while (nodesByRef[candidate]) {
      candidate = `n${++seq}`;
    }
    return candidate;
  };

  const errors = [];

  function flattenStack(items) {
    const flat = [];
    for (const item of items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        errors.push('Every block entry in a script stack must be an object with an opcode.');
        continue;
      }
      flat.push(item);
      if (item.next !== undefined && item.next !== null) {
        if (Array.isArray(item.next)) {
          flat.push(...flattenStack(item.next));
        } else if (typeof item.next === 'object') {
          flat.push(...flattenStack([item.next]));
        } else {
          errors.push(`Block "${item.opcode || 'unknown'}" has an invalid "next" property.`);
        }
      }
    }
    return flat;
  }

  function visitNode(spec, parentContext) {
    if (!spec || typeof spec !== 'object' || typeof spec.opcode !== 'string' || !spec.opcode.trim()) {
      errors.push('Every block in a script plan must specify a non-empty string "opcode".');
      return null;
    }

    const opcode = spec.opcode.trim();
    const def = knowledge.discoverBlock(opcode);
    if (!def) {
      errors.push(`Unknown or unsupported Scratch block opcode: "${opcode}".`);
      return null;
    }
    if (def.shape === 'shadow') {
      errors.push(`Shadow block "${opcode}" cannot be planned as a standalone block.`);
      return null;
    }

    let ref = typeof spec.ref === 'string' && spec.ref.trim() ? spec.ref.trim() : nextAutoRef();
    if (nodesByRef[ref]) {
      errors.push(`Duplicate block ref "${ref}" in script plan.`);
      return null;
    }

    // Validate connection against parent context
    if (parentContext) {
      const { parentNode, parentDef, connectionType, inputName } = parentContext;
      if (connectionType === 'next') {
        if (!parentDef.hasNext) {
          errors.push(
            `Invalid stack: block "${parentNode.opcode}" (${parentNode.ref}) has no next connection, so "${opcode}" cannot follow it.`
          );
          return null;
        }
        if (!def.hasPrevious) {
          errors.push(
            `Invalid stack: block "${opcode}" has no previous connection and cannot attach below "${parentNode.opcode}".`
          );
          return null;
        }
      } else if (connectionType === 'statement') {
        if (!def.hasPrevious) {
          errors.push(
            `Invalid statement child: block "${opcode}" has no previous connection and cannot go inside "${parentNode.opcode}.${inputName}".`
          );
          return null;
        }
      } else if (connectionType === 'boolean' || connectionType === 'value') {
        if (!def.hasOutput) {
          errors.push(
            `Invalid input child: block "${opcode}" has no output connection and cannot fit into "${parentNode.opcode}.${inputName}".`
          );
          return null;
        }
        if (connectionType === 'boolean' && def.outputType !== 'Boolean') {
          errors.push(
            `Type mismatch: "${parentNode.opcode}.${inputName}" requires a Boolean block, but "${opcode}" outputs "${def.outputType || 'Value'}".`
          );
          return null;
        }
      }
    }

    // Validate fields
    const fields = {};
    if (spec.fields !== undefined) {
      if (!spec.fields || typeof spec.fields !== 'object' || Array.isArray(spec.fields)) {
        errors.push(`Block "${opcode}" (${ref}) "fields" must be an object.`);
      } else {
        for (const [fName, fVal] of Object.entries(spec.fields)) {
          if (!Object.prototype.hasOwnProperty.call(def.fields, fName)) {
            errors.push(`Block "${opcode}" has no field named "${fName}".`);
            continue;
          }
          fields[fName] = String(fVal);
        }
      }
    }

    // Separate inputs into literal shadow inputs, nested expression specs, and nested statements
    const literalInputs = {};
    const nestedExpressionInputs = {};
    const statementStacks = {};

    if (spec.inputs !== undefined) {
      if (!spec.inputs || typeof spec.inputs !== 'object' || Array.isArray(spec.inputs)) {
        errors.push(`Block "${opcode}" (${ref}) "inputs" must be an object.`);
      } else {
        for (const [iName, rawVal] of Object.entries(spec.inputs)) {
          const inpDef = def.inputs.find((i) => i.name === iName);
          if (!inpDef) {
            errors.push(`Block "${opcode}" has no input named "${iName}".`);
            continue;
          }

          if (inpDef.type === 'statement') {
            if (Array.isArray(rawVal)) {
              statementStacks[iName] = rawVal;
            } else if (isBlockSpec(rawVal)) {
              statementStacks[iName] = [rawVal];
            } else {
              errors.push(`Statement input "${opcode}.${iName}" must be an array of blocks or put under "statements".`);
            }
          } else if (isBlockSpec(rawVal)) {
            nestedExpressionInputs[iName] = { spec: rawVal, type: inpDef.type };
          } else if (inpDef.type === 'boolean') {
            errors.push(
              `Boolean input "${opcode}.${iName}" requires a Boolean block object (e.g. sensing_keypressed), not a literal value.`
            );
          } else if (!inpDef.shadow) {
            errors.push(`Input "${opcode}.${iName}" has no literal shadow field.`);
          } else if (rawVal !== undefined && rawVal !== null && typeof rawVal !== 'object') {
            literalInputs[iName] = String(rawVal);
          } else {
            errors.push(`Input "${opcode}.${iName}" received an invalid value.`);
          }
        }
      }
    }

    if (spec.statements !== undefined) {
      if (!spec.statements || typeof spec.statements !== 'object' || Array.isArray(spec.statements)) {
        errors.push(`Block "${opcode}" (${ref}) "statements" must be an object mapping input names (e.g. SUBSTACK) to block arrays.`);
      } else {
        for (const [sName, stackVal] of Object.entries(spec.statements)) {
          const inpDef = def.inputs.find((i) => i.name === sName);
          if (!inpDef || inpDef.type !== 'statement') {
            errors.push(`Block "${opcode}" has no statement input named "${sName}".`);
            continue;
          }
          if (Array.isArray(stackVal)) {
            statementStacks[sName] = stackVal;
          } else if (isBlockSpec(stackVal)) {
            statementStacks[sName] = [stackVal];
          } else {
            errors.push(`Statement input "${opcode}.${sName}" must be an array of blocks.`);
          }
        }
      }
    }

    const node = {
      ref,
      opcode,
      def,
      fields,
      literalInputs,
      expectedParentRef: parentContext ? parentContext.parentNode.ref : null,
      expectedConnectionType: parentContext ? parentContext.connectionType : 'root',
      expectedInputName: parentContext ? parentContext.inputName || '' : '',
      expectedSlot: parentContext
        ? parentContext.connectionType === 'next'
          ? 'next'
          : parentContext.inputName
        : 'root',
      expectedNextRef: null,
      expectedChildrenBySlot: {}
    };

    nodes.push(node);
    nodesByRef[ref] = node;

    if (parentContext) {
      if (parentContext.connectionType === 'next') {
        parentContext.parentNode.expectedNextRef = ref;
      } else {
        parentContext.parentNode.expectedChildrenBySlot[parentContext.inputName] = ref;
      }
      connections.push({
        id: `${parentContext.parentNode.ref}->${node.expectedSlot}:${ref}`,
        parentRef: parentContext.parentNode.ref,
        childRef: ref,
        connectionType: parentContext.connectionType,
        inputName: parentContext.inputName || '',
        slot: node.expectedSlot
      });
    }

    // Visit value & boolean reporter inputs first
    for (const [iName, entry] of Object.entries(nestedExpressionInputs)) {
      visitNode(entry.spec, {
        parentNode: node,
        parentDef: def,
        connectionType: entry.type,
        inputName: iName
      });
    }

    // Visit statement stacks in definition order
    for (const [sName, rawStack] of Object.entries(statementStacks)) {
      const stackItems = flattenStack(rawStack);
      let prevNode = null;
      let prevDef = null;
      for (const item of stackItems) {
        const created = visitNode(
          item,
          prevNode
            ? { parentNode: prevNode, parentDef: prevDef, connectionType: 'next', inputName: '' }
            : { parentNode: node, parentDef: def, connectionType: 'statement', inputName: sName }
        );
        if (!created) break;
        prevNode = created;
        prevDef = created.def;
      }
    }

    return node;
  }

  const rootItems = flattenStack(stackSpec);
  let prevRootStackNode = null;
  let prevRootStackDef = null;

  for (const item of rootItems) {
    const created = visitNode(
      item,
      prevRootStackNode
        ? {
            parentNode: prevRootStackNode,
            parentDef: prevRootStackDef,
            connectionType: 'next',
            inputName: ''
          }
        : null
    );
    if (!created) break;
    prevRootStackNode = created;
    prevRootStackDef = created.def;
  }

  if (errors.length > 0 || nodes.length === 0) {
    return {
      ok: false,
      error: errors[0] || 'Script plan produced no valid blocks.',
      errors
    };
  }

  const plan = {
    ok: true,
    rootRef: nodes[0].ref,
    targetName,
    x,
    y,
    nodes,
    nodesByRef,
    connections
  };
  plan.plannedSummary = formatPlanSummary(plan);
  return plan;
}

/**
 * Orchestrates validated plan normalization, dependency-ordered block creation,
 * lifecycle tracking, mandatory post-execution verification, and optional repair.
 */
export class ScriptPlanner {
  constructor({ knowledge, workspace, verifier, repairer = null, settings = null } = {}) {
    this._knowledge = knowledge;
    this._workspace = workspace;
    this._verifier = verifier;
    this._repairer = repairer;
    this._settings = settings;
  }

  async executePlan(
    rawPlan,
    { autoRepair = true, targetName: overrideTarget = '' } = {}
  ) {
    if (this._settings?.isTeacherMode?.()) {
      return {
        ok: false,
        verified: false,
        blockedByTeacherMode: true,
        status: 'blocked_by_teacher_mode',
        error: 'Cannot execute script plan: Teacher Mode is enabled (workspace is strictly read-only).'
      };
    }

    const plan = normalizeScriptPlan(rawPlan, this._knowledge);
    if (!plan.ok) {
      return {
        ok: false,
        verified: false,
        status: 'invalid_plan',
        error: plan.error,
        errors: plan.errors || [plan.error]
      };
    }

    const targetName = overrideTarget || plan.targetName || '';
    const beforeSnapshot = await this._workspace.getWorkspaceSnapshot({ targetName });
    if (!beforeSnapshot.ok) {
      return {
        ok: false,
        verified: false,
        status: 'unable_to_perform',
        error: beforeSnapshot.error
      };
    }

    const beforeBlockIds = new Set(Object.keys(beforeSnapshot.blocksById || {}));
    const blockIdMap = Object.create(null);

    const lifecycle = {
      nodes: Object.fromEntries(
        plan.nodes.map((n) => [
          n.ref,
          { ref: n.ref, opcode: n.opcode, state: 'planned', blockId: null, error: null }
        ])
      ),
      connections: Object.fromEntries(
        plan.connections.map((c) => [
          c.id,
          { ...c, state: 'planned', error: null }
        ])
      )
    };

    let createdCount = 0;
    let firstFailure = null;

    // Topological traversal (plan.nodes always lists parents before children)
    for (const node of plan.nodes) {
      const parentBlockId = node.expectedParentRef ? blockIdMap[node.expectedParentRef] : null;
      if (node.expectedParentRef && !parentBlockId) {
        firstFailure = {
          stage: 'dependency',
          ref: node.ref,
          opcode: node.opcode,
          error: `Skipped "${node.opcode}" (${node.ref}) because parent "${node.expectedParentRef}" was not created.`
        };
        lifecycle.nodes[node.ref].state = 'failed';
        lifecycle.nodes[node.ref].error = firstFailure.error;
        break;
      }

      const createArgs = {
        opcode: node.opcode,
        fields: node.fields,
        inputs: node.literalInputs,
        targetName
      };

      if (parentBlockId) {
        createArgs.parentBlockId = parentBlockId;
        createArgs.connectionType = node.expectedConnectionType;
        if (node.expectedInputName) {
          createArgs.inputName = node.expectedInputName;
        }
      } else {
        if (Number.isFinite(plan.x)) createArgs.x = plan.x;
        if (Number.isFinite(plan.y)) createArgs.y = plan.y;
      }

      const res = await this._workspace.createBlock(createArgs);
      if (!res.ok) {
        lifecycle.nodes[node.ref].state = 'failed';
        lifecycle.nodes[node.ref].error = res.error || 'Block creation or connection failed.';
        const connEntry = Object.values(lifecycle.connections).find((c) => c.childRef === node.ref);
        if (connEntry) {
          connEntry.state = 'failed';
          connEntry.error = lifecycle.nodes[node.ref].error;
        }
        firstFailure = {
          stage: parentBlockId ? 'connection' : 'creation',
          ref: node.ref,
          opcode: node.opcode,
          blockedByTeacherMode: Boolean(res.blockedByTeacherMode),
          error: lifecycle.nodes[node.ref].error
        };
        break;
      }

      createdCount += 1;
      blockIdMap[node.ref] = res.blockId;
      lifecycle.nodes[node.ref].blockId = res.blockId;
      lifecycle.nodes[node.ref].state = parentBlockId ? 'connected' : 'created';

      if (parentBlockId) {
        const connEntry = Object.values(lifecycle.connections).find((c) => c.childRef === node.ref);
        if (connEntry) {
          connEntry.state = 'connected';
        }
      }
    }

    const rootBlockId = blockIdMap[plan.rootRef] || null;
    let verification = await this._verifier.verifyScript({
      plan,
      rootBlockId,
      blockIdMap,
      beforeBlockIds,
      targetName
    });

    let repair = null;
    if (!verification.verified && autoRepair && this._repairer && createdCount > 0) {
      repair = await this._repairer.repairScript({
        plan,
        rootBlockId,
        blockIdMap: verification.blockIdMap || blockIdMap,
        beforeBlockIds,
        targetName
      });
      if (repair?.verification) {
        verification = repair.verification;
      }
      if (repair?.blockIdMap) {
        Object.assign(blockIdMap, repair.blockIdMap);
      }
    }

    if (verification.verified) {
      for (const node of plan.nodes) {
        if (blockIdMap[node.ref]) {
          lifecycle.nodes[node.ref].state = 'verified';
          lifecycle.nodes[node.ref].blockId = blockIdMap[node.ref];
        }
      }
      for (const conn of Object.values(lifecycle.connections)) {
        conn.state = 'verified';
      }
    }

    let status;
    if (verification.verified) {
      status = repair?.repaired ? 'repaired_and_verified' : 'created_and_verified';
    } else if (firstFailure?.blockedByTeacherMode) {
      status = 'blocked_by_teacher_mode';
    } else if (firstFailure && createdCount === 0) {
      status = 'unable_to_perform';
    } else if (firstFailure?.stage === 'connection') {
      status = 'connection_failed';
    } else if (createdCount > 0 && createdCount < plan.nodes.length) {
      status = 'partially_created';
    } else {
      status = 'verification_failed';
    }

    return {
      ok: Boolean(verification.verified),
      verified: Boolean(verification.verified),
      status,
      target: verification.target || beforeSnapshot.target,
      backend: verification.backend || beforeSnapshot.backend,
      rootBlockId: verification.rootBlockId || rootBlockId,
      blockIdMap: { ...blockIdMap },
      plannedCount: plan.nodes.length,
      createdCount,
      firstFailure,
      lifecycle,
      repair,
      mismatches: verification.mismatches || [],
      actualSummary: verification.actualSummary || '',
      plannedSummary: plan.plannedSummary,
      verification
    };
  }
}
