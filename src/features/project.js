/**
 * Isolated read-only Scratch/TurboWarp VM project inspector.
 * Future project-mutating capabilities will live behind explicit user authorization
 * and must always respect Teacher Mode restrictions.
 */

const MAX_SPRITES_IN_SUMMARY = 20;
const MAX_VAR_NAMES = 15;

export class ProjectInspector {
  constructor({ getVm = () => globalThis.Scratch?.vm || null } = {}) {
    this._getVm = getVm;
  }

  isAvailable() {
    const vm = this._getVm();
    return Boolean(vm && vm.runtime && Array.isArray(vm.runtime.targets));
  }

  /**
   * Read-only project structure summary safe to inject into assistant prompts.
   */
  getProjectSummary() {
    const vm = this._getVm();
    if (!vm || !vm.runtime || !Array.isArray(vm.runtime.targets)) {
      return {
        available: false,
        stageName: null,
        spriteCount: 0,
        activeSprite: null,
        sprites: []
      };
    }

    const targets = vm.runtime.targets.filter((target) => target && target.isOriginal !== false);
    const editingTarget = vm.editingTarget || null;
    const sprites = [];
    let stageName = 'Stage';
    let spriteCount = 0;

    for (const target of targets) {
      const name = target.getName ? target.getName() : target.sprite?.name || 'Unnamed';
      const isStage = Boolean(target.isStage);
      if (isStage) {
        stageName = name;
      } else {
        spriteCount += 1;
      }

      if (sprites.length >= MAX_SPRITES_IN_SUMMARY) continue;

      const blocksMap = target.blocks?._blocks || {};
      const blockCount = Object.keys(blocksMap).length;
      const costumes = target.sprite?.costumes || [];
      const variables = target.variables ? Object.values(target.variables) : [];

      const varNames = [];
      const listNames = [];
      for (const v of variables) {
        if (!v || !v.name) continue;
        if (v.type === 'list') {
          if (listNames.length < MAX_VAR_NAMES) listNames.push(v.name);
        } else {
          if (varNames.length < MAX_VAR_NAMES) varNames.push(v.name);
        }
      }

      sprites.push({
        name,
        isStage,
        blockCount,
        costumeCount: Array.isArray(costumes) ? costumes.length : 0,
        variables: varNames,
        lists: listNames
      });
    }

    const activeSprite = editingTarget
      ? editingTarget.getName
        ? editingTarget.getName()
        : editingTarget.sprite?.name || null
      : null;

    return {
      available: true,
      stageName,
      spriteCount,
      activeSprite,
      sprites
    };
  }

  formatContextForPrompt() {
    const summary = this.getProjectSummary();
    if (!summary.available) {
      return '';
    }

    const lines = [
      `Active editor target: ${summary.activeSprite || summary.stageName || 'Unknown'}`,
      `Total sprites (excluding Stage): ${summary.spriteCount}`
    ];

    for (const sprite of summary.sprites) {
      const role = sprite.isStage ? 'Stage' : 'Sprite';
      const parts = [
        `${role} "${sprite.name}"`,
        `${sprite.blockCount} blocks`,
        `${sprite.costumeCount} costumes`
      ];
      if (sprite.variables.length > 0) {
        parts.push(`vars: [${sprite.variables.join(', ')}]`);
      }
      if (sprite.lists.length > 0) {
        parts.push(`lists: [${sprite.lists.join(', ')}]`);
      }
      lines.push(`- ${parts.join(' | ')}`);
    }

    return lines.join('\n');
  }

  /**
   * Architectural safety guard for future project-modifying actions.
   */
  assertMutationAllowed({ teacherMode = false, authorized = false, action = 'modify project' } = {}) {
    if (teacherMode) {
      return {
        allowed: false,
        reason: `Action "${action}" is blocked because Teacher Mode is enabled (strictly read-only).`
      };
    }
    if (!authorized) {
      return {
        allowed: false,
        reason: `Action "${action}" requires explicit user authorization.`
      };
    }
    return { allowed: true, reason: '' };
  }
}
