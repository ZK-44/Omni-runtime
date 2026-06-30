function createFallbackPolicy() {
  const policy = {
    claude_code: ["codex"],
    codex: ["claude_code"],
    openclaw: ["codex"],
  };

  return {
    getFallbackAgents(agentName) {
      return policy[agentName] ? [...policy[agentName]] : [];
    },
  };
}

module.exports = {
  createFallbackPolicy,
};
