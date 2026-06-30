const { OMNI_PM_STATUS } = require("../../../../packages/contracts/src");

function createAgentResult({
  agent,
  role,
  goal,
  status = OMNI_PM_STATUS.SUCCESS,
  result = null,
  error = null,
  retryCount = 0,
  fallbackFrom = null,
  output = null,
} = {}) {
  return {
    agent,
    role,
    goal,
    status,
    result,
    error,
    retryCount,
    fallbackFrom,
    output,
  };
}

function createStepResult({
  step,
  goal,
  requestedAgent,
  actualAgent,
  status,
  result = null,
  error = null,
  retryCount = 0,
  fallbackUsed = false,
} = {}) {
  return {
    step,
    goal,
    requestedAgent,
    actualAgent,
    status,
    result,
    error,
    retryCount,
    fallbackUsed,
  };
}

function createRunResult({
  finalStatus,
  userTask,
  steps,
  auditLogs,
  summary,
  agentMode = "mock",
} = {}) {
  return {
    finalStatus,
    userTask,
    steps,
    auditLogs,
    summary,
    agentMode,
  };
}

module.exports = {
  createAgentResult,
  createStepResult,
  createRunResult,
};
