/**
 * Milestone 1 architectural scaffold for future MCP (Model Context Protocol) integration.
 * Full MCP server transport and tool execution are intentionally deferred to a later milestone.
 */

export class MCPManager {
  constructor({ events = null, settings = null } = {}) {
    this._events = events;
    this._settings = settings;
    this._servers = new Map();
  }

  isEnabled() {
    return false;
  }

  listServers() {
    return [...this._servers.values()];
  }

  listTools() {
    return [];
  }

  /**
   * Future tool invocation gate ensuring Teacher Mode cannot invoke mutating tools.
   */
  canInvokeTool(tool = {}) {
    const teacherMode = this._settings ? this._settings.isTeacherMode() : false;
    if (teacherMode && tool.mutatesProject) {
      return {
        allowed: false,
        reason: 'Mutating MCP tools are disabled while Teacher Mode is enabled.'
      };
    }
    return {
      allowed: false,
      reason: 'MCP integration is not active in this milestone.'
    };
  }
}
