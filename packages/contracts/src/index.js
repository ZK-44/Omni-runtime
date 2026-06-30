const TASK_STATUS = {
  PENDING: "PENDING",
  QUEUED: "QUEUED",
  RUNNING: "RUNNING",
  SUCCEEDED: "SUCCEEDED",
  FAILED: "FAILED",
  CANCELLED: "CANCELLED",
  TIMEOUT: "TIMEOUT",
};

const ADAPTER_KIND = {
  OPENCLAW: "OPENCLAW",
  CODEX: "CODEX",
  CLAUDE: "CLAUDE",
};

const AGENT_KIND = ADAPTER_KIND;

const OMNI_PM_STEP = {
  PLAN: "plan",
  IMPLEMENT: "implement",
  REVIEW: "review",
  ENVIRONMENT_CHECK: "environment_check",
};

const OMNI_PM_STATUS = {
  SUCCESS: "success",
  FAILED: "failed",
  FALLBACK_USED: "fallback_used",
  SKIPPED: "skipped",
  COMPLETED: "completed",
  COMPLETED_WITH_ERRORS: "completed_with_errors",
};

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function validateCreateTaskInput(input) {
  if (!isObject(input)) {
    throw new Error("Task payload must be an object.");
  }

  const { title, adapter, agentKind, description, prompt, priority, maxAttempts, timeoutMs, workspaceRoot, allowedTools } = input;
  const resolvedAdapter = adapter || agentKind;

  if (typeof title !== "string" || title.trim() === "") {
    throw new Error("title is required.");
  }

  if (!Object.prototype.hasOwnProperty.call(ADAPTER_KIND, resolvedAdapter)) {
    throw new Error("adapter is invalid.");
  }

  if (description !== undefined && typeof description !== "string") {
    throw new Error("description must be a string.");
  }

  if (prompt !== undefined && typeof prompt !== "string") {
    throw new Error("prompt must be a string.");
  }

  if (priority !== undefined && !Number.isInteger(priority)) {
    throw new Error("priority must be an integer.");
  }

  if (maxAttempts !== undefined && (!Number.isInteger(maxAttempts) || maxAttempts < 1)) {
    throw new Error("maxAttempts must be a positive integer.");
  }

  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1)) {
    throw new Error("timeoutMs must be a positive integer.");
  }

  if (workspaceRoot !== undefined && (typeof workspaceRoot !== "string" || workspaceRoot.trim() === "")) {
    throw new Error("workspaceRoot must be a non-empty string.");
  }

  if (allowedTools !== undefined) {
    if (!Array.isArray(allowedTools)) {
      throw new Error("allowedTools must be an array.");
    }

    for (const toolName of allowedTools) {
      if (typeof toolName !== "string" || toolName.trim() === "") {
        throw new Error("allowedTools entries must be non-empty strings.");
      }
    }
  }

  return {
    title: title.trim(),
    adapter: resolvedAdapter,
    agentKind: resolvedAdapter,
    description,
    prompt: prompt === undefined ? undefined : prompt.trim(),
    priority,
    maxAttempts,
    timeoutMs,
    workspaceRoot: workspaceRoot === undefined ? undefined : workspaceRoot.trim(),
    allowedTools:
      allowedTools === undefined
        ? undefined
        : allowedTools.map((toolName) => toolName.trim()),
  };
}

module.exports = {
  ADAPTER_KIND,
  AGENT_KIND,
  OMNI_PM_STATUS,
  OMNI_PM_STEP,
  TASK_STATUS,
  validateCreateTaskInput,
};
