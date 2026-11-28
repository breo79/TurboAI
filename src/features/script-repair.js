import { normalizeScriptPlan } from './script-planner.js';

/**
 * Controlled, surgical workspace repair engine.
 * Inspects live workspace state first, verifies uniqueness before reconnecting
 * existing blocks (never creating duplicates of existing misplaced blocks),
 * preserves all unrelated scripts, enforces Teacher Mode read-only rules,
 * and re-verifies after repair.
 */
export class ScriptRepairer {
  constructor({ knowledge, workspace, verifier, settings = null } = {}) {
    this._knowledge = knowledge;
    this._workspace = workspace;
    this._verifier = verifier;
    this._settings = settings;
  }

  _tryMatchMissingNodeToExisting(node, snapshot, mappedIds, allowedCandidateIds) {
    const blocksById = snapshot.blocksById || {};
    const candidates = Object.values(blocksById).filter((b) => {
      if (!b || mappedIds.has(b.id)) return false;
      if (b.opcode !== node.opcode) return false;
      if (allowedCandidateIds && !allowedCandidateIds.has(b.id) && !b.topLevel) return false;
      return true;
    });

    if (candidates.length === 1) {
      return { blockId: candidates[0].id, ambiguous: false };
    }
    if (candidates.length > 1) {
      return { blockId: null, ambiguous: true, candidateIds: candidates.map((c) => c.id) };
    }
    return { blockId: null, ambiguous: false };
  }

  async repairScript({
    plan: rawPlan,
    rootBlockId = null,
    blockIdMap = null,
    beforeBlockIds = null,
    targetName = '',
    maxPasses = 2
  } = {}) {
    if (this._settings?.isTeacherMode?.()) {
      return {
        ok: false,
        repaired: false,
        verified: false,
        blockedByTeacherMode: true,
        status: 'blocked_by_teacher_mode',
        error: 'Cannot repair script: Teacher Mode is enabled (workspace is strictly read-only).'
      };
    }

    const plan = rawPlan?.ok && Array.isArray(rawPlan.nodes)
      ? rawPlan
      : normalizeScriptPlan(rawPlan, this._knowledge);

    if (!plan.ok) {
      return {
        ok: false,
        repaired: false,
        verified: false,
        status: 'invalid_plan',
        error: plan.error
      };
    }

    const effectiveTarget = targetName || plan.targetName || '';
    const beforeVerification = await this._verifier.verifyScript({
      plan,
      rootBlockId,
      blockIdMap,
      beforeBlockIds,
      targetName: effectiveTarget
    });

    if (!beforeVerification.ok && beforeVerification.status === 'workspace_unavailable') {
      return {
        ok: false,
        repaired: false,
        verified: false,
        status: 'unable_to_perform',
        error: beforeVerification.error
      };
    }

    if (beforeVerification.verified) {
      return {
        ok: true,
        repaired: false,
        verified: true,
        status: 'already_verified',
        actions: [],
        beforeVerification,
        verification: beforeVerification,
        blockIdMap: beforeVerification.blockIdMap,
        mismatches: [],
        actualSummary: beforeVerification.actualSummary
      };
    }

    const currentMap = { ...(beforeVerification.blockIdMap || blockIdMap || {}) };
    const rootMismatch = beforeVerification.mismatches.find(
      (m) => m.ref === plan.rootRef && m.type === 'missing_block'
    );
    const opcodeMismatch = beforeVerification.mismatches.find((m) => m.type === 'opcode_mismatch');

    if (rootMismatch || opcodeMismatch) {
      const reason = rootMismatch
        ? `Repair stopped safely: root block "${plan.nodesByRef[plan.rootRef]?.opcode}" does not exist in workspace.`
        : `Repair stopped safely: ${opcodeMismatch.message}`;
      return {
        ok: false,
        repaired: false,
        verified: false,
        status: 'repair_unsafe',
        error: reason,
        actions: [],
        beforeVerification,
        verification: beforeVerification,
        blockIdMap: currentMap,
        mismatches: beforeVerification.mismatches,
        actualSummary: beforeVerification.actualSummary
      };
    }

    const actions = [];
    let latestVerification = beforeVerification;

    for (let pass = 0; pass < maxPasses && !latestVerification.verified; pass += 1) {
      const snapshot = await this._workspace.getWorkspaceSnapshot({ targetName: effectiveTarget });
      if (!snapshot.ok) {
        return {
          ok: false,
          repaired: actions.length > 0,
          verified: false,
          status: 'unable_to_perform',
          error: snapshot.error,
          actions
        };
      }

      const mappedIds = new Set(Object.values(currentMap).filter(Boolean));
      const newIds = beforeBlockIds instanceof Set
        ? new Set(Object.keys(snapshot.blocksById || {}).filter((id) => !beforeBlockIds.has(id)))
        : null;

      // Resolve any uniquely-matching unmapped existing blocks (e.g., detached reporter or misplaced stack block)
      for (const node of plan.nodes) {
        if (currentMap[node.ref] && snapshot.blocksById[currentMap[node.ref]]) continue;
        const match = this._tryMatchMissingNodeToExisting(node, snapshot, mappedIds, newIds);
        if (match.ambiguous) {
          return {
            ok: false,
            repaired: actions.length > 0,
            verified: false,
            status: 'repair_unsafe',
            error: `Repair stopped safely: found multiple candidate blocks (${match.candidateIds.join(', ')}) for "${node.opcode}" (${node.ref}).`,
            actions,
            beforeVerification,
            verification: latestVerification,
            blockIdMap: currentMap,
            mismatches: latestVerification.mismatches,
            actualSummary: latestVerification.actualSummary
          };
        }
        if (match.blockId) {
          currentMap[node.ref] = match.blockId;
          mappedIds.add(match.blockId);
        }
      }

      const plannedById = Object.create(null);
      for (const [ref, id] of Object.entries(currentMap)) {
        if (id) plannedById[id] = ref;
      }

      let madeProgress = false;

      // Step 1: Detach any mapped block that is currently glued to an unplanned next slot
      // so moving a misplaced middle block does not drag unrelated siblings along.
      for (const node of plan.nodes) {
        const blockId = currentMap[node.ref];
        const actual = blockId ? snapshot.blocksById[blockId] : null;
        if (!actual) continue;

        if (!node.expectedNextRef && actual.nextId && plannedById[actual.nextId]) {
          const detachRes = await this._workspace.detachBlock({
            blockId: actual.nextId,
            healStack: true,
            targetName: effectiveTarget
          });
          if (!detachRes.ok) {
            return {
              ok: false,
              repaired: actions.length > 0,
              verified: false,
              blockedByTeacherMode: Boolean(detachRes.blockedByTeacherMode),
              status: detachRes.blockedByTeacherMode ? 'blocked_by_teacher_mode' : 'repair_failed',
              error: detachRes.error,
              actions,
              beforeVerification,
              verification: latestVerification,
              blockIdMap: currentMap,
              mismatches: latestVerification.mismatches,
              actualSummary: latestVerification.actualSummary
            };
          }
          actions.push({
            type: 'detach_misplaced_block',
            blockId: actual.nextId,
            fromParentId: blockId,
            fromSlot: 'next'
          });
          madeProgress = true;
        }
      }

      // Refresh snapshot after detachments
      const midSnapshot = madeProgress
        ? await this._workspace.getWorkspaceSnapshot({ targetName: effectiveTarget })
        : snapshot;
      const liveBlocks = midSnapshot.blocksById || {};

      // Step 2: Traverse in topological order: create missing blocks OR reconnect existing misplaced blocks,
      // and repair mismatched fields / literal inputs.
      for (const node of plan.nodes) {
        let blockId = currentMap[node.ref] || null;
        const parentBlockId = node.expectedParentRef ? currentMap[node.expectedParentRef] : null;

        if (!blockId || !liveBlocks[blockId]) {
          if (node.expectedParentRef && !parentBlockId) {
            continue;
          }
          const createRes = await this._workspace.createBlock({
            opcode: node.opcode,
            fields: node.fields,
            inputs: node.literalInputs,
            parentBlockId,
            connectionType: parentBlockId ? node.expectedConnectionType : '',
            inputName: node.expectedInputName || '',
            targetName: effectiveTarget
          });
          if (!createRes.ok) {
            return {
              ok: false,
              repaired: actions.length > 0,
              verified: false,
              blockedByTeacherMode: Boolean(createRes.blockedByTeacherMode),
              status: createRes.blockedByTeacherMode ? 'blocked_by_teacher_mode' : 'repair_failed',
              error: createRes.error,
              actions,
              beforeVerification,
              verification: latestVerification,
              blockIdMap: currentMap,
              mismatches: latestVerification.mismatches,
              actualSummary: latestVerification.actualSummary
            };
          }
          blockId = createRes.blockId;
          currentMap[node.ref] = blockId;
          actions.push({
            type: 'create_missing_block',
            ref: node.ref,
            opcode: node.opcode,
            blockId,
            parentBlockId,
            slot: node.expectedSlot
          });
          madeProgress = true;
          continue;
        }

        const actual = liveBlocks[blockId];
        if (
          node.expectedParentRef &&
          parentBlockId &&
          (actual.parentId !== parentBlockId || actual.parentSlot !== node.expectedSlot)
        ) {
          const connRes = await this._workspace.connectBlocks({
            parentBlockId,
            childBlockId: blockId,
            connectionType: node.expectedConnectionType,
            inputName: node.expectedInputName || '',
            healOldStack: true,
            targetName: effectiveTarget
          });
          if (!connRes.ok) {
            return {
              ok: false,
              repaired: actions.length > 0,
              verified: false,
              blockedByTeacherMode: Boolean(connRes.blockedByTeacherMode),
              status: connRes.blockedByTeacherMode ? 'blocked_by_teacher_mode' : 'repair_failed',
              error: connRes.error,
              actions,
              beforeVerification,
              verification: latestVerification,
              blockIdMap: currentMap,
              mismatches: latestVerification.mismatches,
              actualSummary: latestVerification.actualSummary
            };
          }
          actions.push({
            type: 'reconnect_existing_block',
            ref: node.ref,
            opcode: node.opcode,
            blockId,
            fromParentId: actual.parentId,
            fromSlot: actual.parentSlot,
            toParentId: parentBlockId,
            toSlot: node.expectedSlot
          });
          madeProgress = true;
        }

        // Repair fields
        for (const [fName, expectedVal] of Object.entries(node.fields || {})) {
          if (String(actual.fields?.[fName] ?? '') !== String(expectedVal)) {
            const fieldRes = await this._workspace.setBlockField({
              blockId,
              fieldName: fName,
              value: expectedVal,
              targetName: effectiveTarget
            });
            if (fieldRes.ok) {
              actions.push({
                type: 'set_field',
                blockId,
                fieldName: fName,
                value: String(expectedVal)
              });
              madeProgress = true;
            }
          }
        }

        // Repair literal inputs
        for (const [iName, expectedVal] of Object.entries(node.literalInputs || {})) {
          const inp = actual.inputs?.[iName];
          const shadowFields = inp?.shadow?.fields ? Object.values(inp.shadow.fields) : [];
          const actualVal = !inp?.blockId && shadowFields.length > 0 ? String(shadowFields[0]) : null;
          if (actualVal !== String(expectedVal)) {
            const inpRes = await this._workspace.setBlockInput({
              blockId,
              inputName: iName,
              value: expectedVal,
              targetName: effectiveTarget
            });
            if (inpRes.ok) {
              actions.push({
                type: 'set_input',
                blockId,
                inputName: iName,
                value: String(expectedVal)
              });
              madeProgress = true;
            }
          }
        }
      }

      latestVerification = await this._verifier.verifyScript({
        plan,
        rootBlockId: currentMap[plan.rootRef] || rootBlockId,
        blockIdMap: currentMap,
        beforeBlockIds,
        targetName: effectiveTarget
      });

      if (!madeProgress) break;
    }

    return {
      ok: Boolean(latestVerification.verified),
      repaired: actions.length > 0,
      verified: Boolean(latestVerification.verified),
      status: latestVerification.verified ? 'repaired_and_verified' : 'repair_failed',
      actions,
      beforeVerification,
      verification: latestVerification,
      blockIdMap: latestVerification.blockIdMap || currentMap,
      mismatches: latestVerification.mismatches || [],
      actualSummary: latestVerification.actualSummary || ''
    };
  }
}
