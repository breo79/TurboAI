import { normalizeScriptPlan } from './script-planner.js';
import { formatBlockTreeSummary } from './workspace.js';

function getLiteralSlotValue(node, slotName) {
  const inp = node?.inputs?.[slotName];
  if (!inp || inp.blockId) return undefined;
  const shadow = inp.shadow;
  if (!shadow?.fields) return undefined;
  const vals = Object.values(shadow.fields);
  return vals.length > 0 ? String(vals[0]) : undefined;
}

function collectSubtreeIds(treeNode, out = new Set()) {
  if (!treeNode || out.has(treeNode.id)) return out;
  out.add(treeNode.id);
  for (const inp of Object.values(treeNode.inputs || {})) {
    if (inp?.block) collectSubtreeIds(inp.block, out);
  }
  if (treeNode.next) collectSubtreeIds(treeNode.next, out);
  return out;
}

function indexTreeNodes(treeNode, map = new Map()) {
  if (!treeNode || map.has(treeNode.id)) return map;
  map.set(treeNode.id, treeNode);
  for (const inp of Object.values(treeNode.inputs || {})) {
    if (inp?.block) indexTreeNodes(inp.block, map);
  }
  if (treeNode.next) indexTreeNodes(treeNode.next, map);
  return map;
}

/**
 * Workspace-grounded structural verifier.
 * Inspects the live Blockly workspace (or VM fallback) directly and compares
 * every expected block, parent/slot relationship, field value, literal shadow input,
 * and unexpected/detached blocks against the actual workspace state.
 */
export class ScriptVerifier {
  constructor({ knowledge, workspace } = {}) {
    this._knowledge = knowledge;
    this._workspace = workspace;
  }

  _inferBlockIdMapFromRoot(plan, snapshot, rootBlockId) {
    const map = Object.create(null);
    if (!rootBlockId || !snapshot.blocksById[rootBlockId]) return map;

    const rootTree = snapshot.scripts.find((s) => s.rootBlockId === rootBlockId)?.tree || snapshot.blocksById[rootBlockId];
    const subtreeIds = collectSubtreeIds(rootTree);
    const usedIds = new Set();

    map[plan.rootRef] = rootBlockId;
    usedIds.add(rootBlockId);

    // Pass 1: exact structural slot matching starting from mapped root
    for (const node of plan.nodes) {
      if (node.ref === plan.rootRef || map[node.ref]) continue;
      if (!node.expectedParentRef || !map[node.expectedParentRef]) continue;
      const actualParent = snapshot.blocksById[map[node.expectedParentRef]];
      if (!actualParent) continue;

      let candidateId = null;
      if (node.expectedConnectionType === 'next') {
        candidateId = actualParent.nextId || null;
      } else {
        candidateId = actualParent.inputs?.[node.expectedInputName]?.blockId || null;
      }

      if (candidateId && snapshot.blocksById[candidateId] && !usedIds.has(candidateId)) {
        map[node.ref] = candidateId;
        usedIds.add(candidateId);
      }
    }

    // Pass 2: if a planned node was misplaced into the same script tree (e.g., if.next instead of if.SUBSTACK),
    // map it unambiguously when there is a single unmapped block of that opcode in the script subtree
    for (const node of plan.nodes) {
      if (map[node.ref]) continue;
      const candidates = [...subtreeIds].filter(
        (id) => !usedIds.has(id) && snapshot.blocksById[id]?.opcode === node.opcode
      );
      if (candidates.length === 1) {
        map[node.ref] = candidates[0];
        usedIds.add(candidates[0]);
      }
    }

    return map;
  }

  async verifyScript({
    plan: rawPlan,
    rootBlockId = null,
    blockIdMap = null,
    beforeBlockIds = null,
    targetName = ''
  } = {}) {
    const plan = rawPlan?.ok && Array.isArray(rawPlan.nodes)
      ? rawPlan
      : normalizeScriptPlan(rawPlan, this._knowledge);

    if (!plan.ok) {
      return {
        ok: false,
        verified: false,
        status: 'invalid_plan',
        error: plan.error,
        mismatches: [{ type: 'invalid_plan', message: plan.error }]
      };
    }

    const effectiveTarget = targetName || plan.targetName || '';
    const snapshot = await this._workspace.getWorkspaceSnapshot({ targetName: effectiveTarget });
    if (!snapshot.ok) {
      return {
        ok: false,
        verified: false,
        status: 'workspace_unavailable',
        error: snapshot.error,
        mismatches: [{ type: 'workspace_unavailable', message: snapshot.error }]
      };
    }

    const blocksById = snapshot.blocksById || {};
    const resolvedMap = blockIdMap ? { ...blockIdMap } : Object.create(null);

    if (!resolvedMap[plan.rootRef] && rootBlockId) {
      Object.assign(resolvedMap, this._inferBlockIdMapFromRoot(plan, snapshot, rootBlockId));
    }

    const actualRootId = resolvedMap[plan.rootRef] || rootBlockId || null;
    const mismatches = [];
    const expectedIds = new Set(Object.values(resolvedMap).filter(Boolean));
    let checkedConnections = 0;

    // 1. Verify every planned node exists, has right opcode, fields, literal inputs, and no unexpected children
    for (const node of plan.nodes) {
      const actualId = resolvedMap[node.ref] || null;
      if (!actualId || !blocksById[actualId]) {
        mismatches.push({
          type: 'missing_block',
          ref: node.ref,
          opcode: node.opcode,
          parentRef: node.expectedParentRef,
          expectedSlot: node.expectedSlot,
          message: `Missing expected block "${node.opcode}" (${node.ref}) at ${
            node.expectedParentRef ? `${node.expectedParentRef}.${node.expectedSlot}` : 'root'
          }.`
        });
        continue;
      }

      const actual = blocksById[actualId];
      if (actual.shadow) {
        mismatches.push({
          type: 'unexpected_shadow',
          ref: node.ref,
          blockId: actualId,
          opcode: node.opcode,
          message: `Block "${actualId}" (${node.ref}) is unexpectedly marked as a shadow block.`
        });
      }

      if (actual.opcode !== node.opcode) {
        mismatches.push({
          type: 'opcode_mismatch',
          ref: node.ref,
          blockId: actualId,
          expectedOpcode: node.opcode,
          actualOpcode: actual.opcode,
          message: `Expected block "${actualId}" to have opcode "${node.opcode}", found "${actual.opcode}".`
        });
        continue;
      }

      if (node.ref === plan.rootRef && !actual.topLevel) {
        mismatches.push({
          type: 'root_not_top_level',
          ref: node.ref,
          blockId: actualId,
          actualParentId: actual.parentId,
          message: `Root block "${node.opcode}" (${actualId}) is not top-level (parentId=${actual.parentId}).`
        });
      }

      // Parent & slot verification (distinguishes next vs SUBSTACK vs CONDITION vs value input)
      if (node.expectedParentRef) {
        checkedConnections += 1;
        const expectedParentId = resolvedMap[node.expectedParentRef] || null;
        if (!actual.parentId) {
          mismatches.push({
            type: 'detached_block',
            ref: node.ref,
            blockId: actualId,
            opcode: node.opcode,
            expectedParentRef: node.expectedParentRef,
            expectedParentId,
            expectedConnectionType: node.expectedConnectionType,
            expectedInputName: node.expectedInputName,
            expectedSlot: node.expectedSlot,
            message: `Block "${node.opcode}" (${actualId}) is detached instead of connected to ${node.expectedParentRef}.${node.expectedSlot}.`
          });
        } else if (expectedParentId && actual.parentId !== expectedParentId) {
          const actualParentOpcode = blocksById[actual.parentId]?.opcode || 'unknown';
          mismatches.push({
            type: 'wrong_parent',
            ref: node.ref,
            blockId: actualId,
            opcode: node.opcode,
            expectedParentRef: node.expectedParentRef,
            expectedParentId,
            expectedConnectionType: node.expectedConnectionType,
            expectedInputName: node.expectedInputName,
            expectedSlot: node.expectedSlot,
            actualParentId: actual.parentId,
            actualParentOpcode,
            actualSlot: actual.parentSlot,
            message: `Block "${node.opcode}" (${actualId}) is connected to "${actualParentOpcode}.${actual.parentSlot}" (${actual.parentId}) instead of "${node.expectedParentRef}.${node.expectedSlot}" (${expectedParentId}).`
          });
        } else if (actual.parentSlot !== node.expectedSlot) {
          mismatches.push({
            type: 'wrong_slot',
            ref: node.ref,
            blockId: actualId,
            opcode: node.opcode,
            expectedParentRef: node.expectedParentRef,
            expectedParentId,
            expectedConnectionType: node.expectedConnectionType,
            expectedInputName: node.expectedInputName,
            expectedSlot: node.expectedSlot,
            actualParentId: actual.parentId,
            actualSlot: actual.parentSlot,
            message: `Block "${node.opcode}" (${actualId}) is attached to "${actual.parentId}.${actual.parentSlot}" instead of "${actual.parentId}.${node.expectedSlot}".`
          });
        }
      }

      // Check for unexpected next block when plan expects end of stack
      if (!node.expectedNextRef && actual.nextId) {
        const extraNext = blocksById[actual.nextId];
        mismatches.push({
          type: 'unexpected_next_block',
          ref: node.ref,
          blockId: actualId,
          extraBlockId: actual.nextId,
          extraOpcode: extraNext?.opcode || 'unknown',
          message: `Block "${node.opcode}" (${actualId}) has unexpected next block "${extraNext?.opcode || actual.nextId}" (${actual.nextId}) attached below it.`
        });
      }

      // Verify fields
      for (const [fName, expectedVal] of Object.entries(node.fields || {})) {
        const actualVal = actual.fields?.[fName];
        if (String(actualVal ?? '') !== String(expectedVal)) {
          mismatches.push({
            type: 'field_mismatch',
            ref: node.ref,
            blockId: actualId,
            fieldName: fName,
            expectedValue: String(expectedVal),
            actualValue: actualVal !== undefined ? String(actualVal) : null,
            message: `Field "${node.opcode}.${fName}" expected "${expectedVal}", found "${actualVal}".`
          });
        }
      }

      // Verify literal input values (and confirm no non-shadow block replaced the literal)
      for (const [iName, expectedVal] of Object.entries(node.literalInputs || {})) {
        const inp = actual.inputs?.[iName];
        if (inp?.blockId) {
          mismatches.push({
            type: 'unexpected_child_in_slot',
            ref: node.ref,
            blockId: actualId,
            inputName: iName,
            extraBlockId: inp.blockId,
            message: `Input "${node.opcode}.${iName}" expected literal value "${expectedVal}", but found attached block "${inp.blockId}".`
          });
          continue;
        }
        const actualVal = getLiteralSlotValue(actual, iName);
        if (String(actualVal ?? '') !== String(expectedVal)) {
          mismatches.push({
            type: 'input_value_mismatch',
            ref: node.ref,
            blockId: actualId,
            inputName: iName,
            expectedValue: String(expectedVal),
            actualValue: actualVal !== undefined ? String(actualVal) : null,
            message: `Input "${node.opcode}.${iName}" expected "${expectedVal}", found "${actualVal}".`
          });
        }
      }

      // Verify statement / expression slots that should remain empty have no stray attached child
      for (const inpDef of node.def.inputs || []) {
        if (Object.prototype.hasOwnProperty.call(node.expectedChildrenBySlot, inpDef.name)) continue;
        if (Object.prototype.hasOwnProperty.call(node.literalInputs, inpDef.name)) continue;
        const actualInp = actual.inputs?.[inpDef.name];
        if (actualInp?.blockId) {
          mismatches.push({
            type: 'unexpected_child_in_slot',
            ref: node.ref,
            blockId: actualId,
            inputName: inpDef.name,
            extraBlockId: actualInp.blockId,
            message: `Input "${node.opcode}.${inpDef.name}" expected to be empty/default, but contains block "${actualInp.blockId}".`
          });
        }
      }
    }

    // 2. Detect unexpected detached/extra blocks created in this operation
    if (beforeBlockIds instanceof Set) {
      for (const [id, block] of Object.entries(blocksById)) {
        if (beforeBlockIds.has(id) || expectedIds.has(id)) continue;
        mismatches.push({
          type: 'unexpected_extra_block',
          blockId: id,
          opcode: block.opcode,
          topLevel: block.topLevel,
          parentId: block.parentId,
          parentSlot: block.parentSlot,
          message: `Unexpected extra ${block.topLevel ? 'detached ' : ''}block "${block.opcode}" (${id}) found in workspace.`
        });
      }
    }

    // Build actual structural summary from the live workspace, NEVER from the plan
    let actualTree = null;
    let actualSummary = '';

    if (actualRootId) {
      const rootScript = snapshot.scripts.find((s) => s.rootBlockId === actualRootId);
      if (rootScript) {
        actualTree = rootScript.tree;
        actualSummary = rootScript.summary;
      } else {
        const res = await this._workspace.inspectScript({ rootBlockId: actualRootId, targetName: effectiveTarget });
        if (res.ok) {
          actualTree = res.tree;
          actualSummary = res.summary;
        }
      }
    }

    // Include any detached blocks created during this run in the workspace summary so nothing is hidden
    const treeNodeIndex = actualTree ? indexTreeNodes(actualTree) : new Map();
    const detachedSummaries = [];
    for (const [ref, id] of Object.entries(resolvedMap)) {
      if (!id || treeNodeIndex.has(id) || !blocksById[id]) continue;
      const extraRes = await this._workspace.inspectScript({ rootBlockId: id, targetName: effectiveTarget });
      if (extraRes.ok && blocksById[id].topLevel) {
        detachedSummaries.push(`[Detached stack for ${ref}]:\n${extraRes.summary}`);
      }
    }

    if (detachedSummaries.length > 0) {
      actualSummary = [actualSummary, ...detachedSummaries].filter(Boolean).join('\n\n');
    } else if (!actualSummary && snapshot.scripts.length > 0) {
      actualSummary = snapshot.scripts.map((s) => s.summary).join('\n\n');
    }

    const verified = mismatches.length === 0;
    return {
      ok: verified,
      verified,
      status: verified ? 'verified' : 'verification_failed',
      backend: snapshot.backend,
      target: snapshot.target,
      rootBlockId: actualRootId,
      blockIdMap: resolvedMap,
      checkedNodes: plan.nodes.length,
      checkedConnections,
      mismatches,
      actualTree,
      actualSummary,
      plannedSummary: plan.plannedSummary
    };
  }
}

export { formatBlockTreeSummary };
