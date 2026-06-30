class AgentCallError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "AgentCallError";
    this.agentName = options.agentName || null;
    this.stepName = options.stepName || null;
    this.code = options.code || "AGENT_CALL_FAILED";
  }
}

class AgentTimeoutError extends AgentCallError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code || "AGENT_TIMEOUT",
    });
    this.name = "AgentTimeoutError";
  }
}

class FallbackExhaustedError extends AgentCallError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code || "FALLBACK_EXHAUSTED",
    });
    this.name = "FallbackExhaustedError";
  }
}

class AgentUnavailableError extends AgentCallError {
  constructor(message, options = {}) {
    super(message, {
      ...options,
      code: options.code || "AGENT_UNAVAILABLE",
    });
    this.name = "AgentUnavailableError";
  }
}

module.exports = {
  AgentCallError,
  AgentUnavailableError,
  AgentTimeoutError,
  FallbackExhaustedError,
};
