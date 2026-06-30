const { OMNI_PM_STATUS, OMNI_PM_STEP } = require("../../../../packages/contracts/src");
const { createRunResult, createStepResult } = require("./models");
const { AgentCallError, AgentTimeoutError } = require("./errors");
const { createFallbackPolicy } = require("./fallback-policy");
const { createDefaultAgentTools } = require("./tools");
const { recordRunCompleted, recordRunStarted, recordStepEvent } = require("./audit-helpers");

const OPENCLAW_KEYWORDS = [
  "browser",
  "web",
  "localhost",
  "127.0.0.1",
  "dashboard",
  "openclaw",
  "desktop",
  "page",
  "site",
  "ui",
  "browser check",
  "local run",
  "browser issue",
  "local env",
  "webpage",
  "browser tab",
  "浏览器",
  "网页",
  "本地运行",
  "桌面操作",
];

function createOmniPmService(options = {}) {
  const auditService = options.auditService;
  if (!auditService || typeof auditService.record !== "function") {
    throw new Error("Omni PM requires auditService.record(event).");
  }

  const tools = options.tools || createDefaultAgentTools({ env: options.env || process.env, runner: options.runner });
  const fallbackPolicy = options.fallbackPolicy || createFallbackPolicy();

  return {
    async run(input, requestContext = {}) {
      const userTask = validateUserTask(input && input.userTask);
      const simulation = normalizeSimulation(input && input.simulation);
      const agentMode = normalizeAgentMode(input && input.agentMode);
      const auditLogs = [];
      const steps = [];
      const runContext = {
        userId: requestContext.userId || null,
        userTask,
      };

      await recordRunStarted(auditService, auditLogs, runContext);

      for (const stepDefinition of buildStepDefinitions(userTask)) {
        if (!stepDefinition.when) {
          steps.push(createStepResult({
            step: stepDefinition.step,
            goal: stepDefinition.goal,
            requestedAgent: stepDefinition.agent,
            actualAgent: null,
            status: OMNI_PM_STATUS.SKIPPED,
            result: "Skipped because the task does not require browser or local environment inspection.",
          }));
          continue;
        }

        const stepResult = await executeStep({
          stepDefinition,
          userTask,
          simulation,
          userId: runContext.userId,
          agentMode,
          tools,
          fallbackPolicy,
          auditService,
          auditLogs,
        });
        steps.push(stepResult);
      }

      const finalStatus = computeFinalStatus(steps);
      const summary = buildSummary(steps, finalStatus, agentMode);

      await recordRunCompleted(auditService, auditLogs, {
        userId: runContext.userId,
        finalStatus,
        summary,
        failedSteps: steps.filter((step) => step.status === OMNI_PM_STATUS.FAILED).map((step) => step.step),
      });

      return createRunResult({
        finalStatus,
        userTask,
        steps,
        auditLogs,
        summary,
        agentMode,
      });
    },
  };
}

function buildStepDefinitions(userTask) {
  return [
    {
      step: OMNI_PM_STEP.PLAN,
      agent: "claude_code",
      goal: "Analyze the task and produce an implementation plan.",
      when: true,
    },
    {
      step: OMNI_PM_STEP.IMPLEMENT,
      agent: "codex",
      goal: "Implement the requested change from the approved plan.",
      when: true,
    },
    {
      step: OMNI_PM_STEP.REVIEW,
      agent: "claude_code",
      goal: "Review the implementation and identify regressions or missing tests.",
      when: true,
    },
    {
      step: OMNI_PM_STEP.ENVIRONMENT_CHECK,
      agent: "openclaw",
      goal: "Inspect the local environment, browser, or desktop behavior.",
      when: shouldRunOpenClaw(userTask),
    },
  ];
}

async function executeStep({
  stepDefinition,
  userTask,
  simulation,
  userId,
  agentMode,
  tools,
  fallbackPolicy,
  auditService,
  auditLogs,
}) {
  const execution = await runAgentWithFallback(stepDefinition.agent, {
    requestedAgent: stepDefinition.agent,
    userTask,
    stepName: stepDefinition.step,
    goal: stepDefinition.goal,
    simulation,
    agentMode,
    visitedAgents: new Set(),
    userId,
    auditService,
    auditLogs,
    tools,
    fallbackPolicy,
  });

  return createStepResult({
    step: stepDefinition.step,
    goal: stepDefinition.goal,
    requestedAgent: stepDefinition.agent,
    actualAgent: execution.agent,
    status: execution.status,
    result: execution.result,
    error: execution.error,
    retryCount: execution.retryCount,
    fallbackUsed: execution.fallbackFrom !== null,
  });
}

async function runAgentWithFallback(agentName, context) {
  const visitedAgents = new Set(context.visitedAgents);
  visitedAgents.add(agentName);
  const tool = context.tools[agentName];

  if (!tool) {
    return createFailedExecution(agentName, "Agent tool is not registered.");
  }

  const failures = [];
  const maxAttempts = Math.max(1, Number(tool.maxRetries || 0) + 1);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const input = {
      userTask: context.userTask,
      goal: context.goal,
      context: {
        simulation: context.simulation,
        stepName: context.stepName,
        tool,
        agentMode: context.agentMode,
      },
    };

    await recordStepEvent(context.auditService, context.auditLogs, {
      userId: context.userId,
      eventType: "omni_pm.step.started",
      message: `Omni PM step ${context.stepName} started with ${agentName}.`,
      status: "started",
      stepName: context.stepName,
      agentName,
      goal: context.goal,
      input,
      output: null,
      retryCount: attempt - 1,
      fallbackFrom: agentName === context.requestedAgent ? null : context.requestedAgent,
    });

    try {
      const result = await runWithTimeout(
        tool.handler(input),
        Number(tool.timeoutSeconds || 0) * 1000,
        `${agentName} timed out.`,
        { agentName, stepName: context.stepName },
      );

      const status = agentName === context.requestedAgent ? OMNI_PM_STATUS.SUCCESS : OMNI_PM_STATUS.FALLBACK_USED;
      await recordStepEvent(context.auditService, context.auditLogs, {
        userId: context.userId,
        eventType: status === OMNI_PM_STATUS.FALLBACK_USED ? "omni_pm.step.fallback.used" : "omni_pm.step.succeeded",
        message:
          status === OMNI_PM_STATUS.FALLBACK_USED
            ? `Fallback agent ${agentName} succeeded for step ${context.stepName}.`
            : `Agent ${agentName} succeeded for step ${context.stepName}.`,
        status,
        stepName: context.stepName,
        agentName,
        goal: context.goal,
        input,
        output: result.result,
        retryCount: attempt - 1,
        fallbackFrom: agentName === context.requestedAgent ? null : context.requestedAgent,
      });

      return {
        agent: agentName,
        status,
        result: result.result,
        error: null,
        retryCount: attempt - 1,
        fallbackFrom: agentName === context.requestedAgent ? null : context.requestedAgent,
      };
    } catch (error) {
      const normalizedError = normalizeAgentError(error, agentName, context.stepName);
      failures.push(normalizedError.message);

      await recordStepEvent(context.auditService, context.auditLogs, {
        userId: context.userId,
        eventType: "omni_pm.step.failed",
        message: `Agent ${agentName} failed for step ${context.stepName}.`,
        status: OMNI_PM_STATUS.FAILED,
        stepName: context.stepName,
        agentName,
        goal: context.goal,
        input,
        output: null,
        retryCount: attempt - 1,
        fallbackFrom: agentName === context.requestedAgent ? null : context.requestedAgent,
        errorMessage: normalizedError.message,
      });
    }
  }

  for (const fallbackAgent of resolveFallbackAgents(agentName, tool, context.fallbackPolicy)) {
    if (visitedAgents.has(fallbackAgent)) {
      continue;
    }

    const fallbackResult = await runAgentWithFallback(fallbackAgent, {
      ...context,
      visitedAgents,
    });

    if (fallbackResult.status !== OMNI_PM_STATUS.FAILED) {
      return {
        ...fallbackResult,
        fallbackFrom: fallbackResult.fallbackFrom || agentName,
      };
    }

    if (fallbackResult.error) {
      failures.push(fallbackResult.error);
    }
  }

  return createFailedExecution(agentName, failures.filter(Boolean).join(" | ") || `${agentName} failed.`, maxAttempts - 1);
}

function createFailedExecution(agentName, error, retryCount = 0) {
  return {
    agent: agentName,
    status: OMNI_PM_STATUS.FAILED,
    result: null,
    error,
    retryCount,
    fallbackFrom: null,
  };
}

function resolveFallbackAgents(agentName, tool, fallbackPolicy) {
  const fromTool = Array.isArray(tool.fallbackAgents) ? tool.fallbackAgents : [];
  const fromPolicy = fallbackPolicy.getFallbackAgents(agentName);
  return Array.from(new Set([...fromTool, ...fromPolicy]));
}

function runWithTimeout(promise, timeoutMs, message, options = {}) {
  if (!timeoutMs || timeoutMs < 1) {
    return promise;
  }

  let timeoutHandle;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new AgentTimeoutError(message, options));
    }, timeoutMs);
  });

  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timeoutHandle));
}

function normalizeAgentError(error, agentName, stepName) {
  if (error instanceof AgentCallError || error instanceof AgentTimeoutError) {
    return error;
  }

  if (error instanceof Error) {
    return new AgentCallError(error.message, { agentName, stepName });
  }

  return new AgentCallError(String(error), { agentName, stepName });
}

function shouldRunOpenClaw(userTask) {
  const normalized = userTask.toLowerCase();
  return OPENCLAW_KEYWORDS.some((keyword) => normalized.includes(keyword.toLowerCase()));
}

function validateUserTask(userTask) {
  if (typeof userTask !== "string" || userTask.trim() === "") {
    const error = new Error("userTask is required.");
    error.statusCode = 400;
    throw error;
  }

  return userTask.trim();
}

function normalizeSimulation(simulation) {
  if (simulation === undefined) {
    return { failures: {} };
  }

  if (!simulation || typeof simulation !== "object" || Array.isArray(simulation)) {
    const error = new Error("simulation must be an object when provided.");
    error.statusCode = 400;
    throw error;
  }

  const failures = {};
  if (simulation.failures !== undefined) {
    if (!simulation.failures || typeof simulation.failures !== "object" || Array.isArray(simulation.failures)) {
      const error = new Error("simulation.failures must be an object when provided.");
      error.statusCode = 400;
      throw error;
    }

    for (const [agentName, count] of Object.entries(simulation.failures)) {
      if (!Number.isInteger(count) || count < 0) {
        const error = new Error("simulation.failures values must be non-negative integers.");
        error.statusCode = 400;
        throw error;
      }
      failures[agentName] = count;
    }
  }

  return { failures };
}

function normalizeAgentMode(agentMode) {
  if (agentMode === undefined) {
    return "mock";
  }

  if (agentMode === "mock" || agentMode === "hybrid" || agentMode === "real") {
    return agentMode;
  }

  const error = new Error("agentMode must be one of mock, hybrid, or real.");
  error.statusCode = 400;
  throw error;
}

function computeFinalStatus(steps) {
  const failedCount = steps.filter((step) => step.status === OMNI_PM_STATUS.FAILED).length;
  const successCount = steps.filter((step) => step.status === OMNI_PM_STATUS.SUCCESS || step.status === OMNI_PM_STATUS.FALLBACK_USED).length;

  if (failedCount === 0) {
    return OMNI_PM_STATUS.COMPLETED;
  }

  if (successCount > 0) {
    return OMNI_PM_STATUS.COMPLETED_WITH_ERRORS;
  }

  return OMNI_PM_STATUS.FAILED;
}

function buildSummary(steps, finalStatus, agentMode) {
  const succeeded = steps
    .filter((step) => step.status === OMNI_PM_STATUS.SUCCESS || step.status === OMNI_PM_STATUS.FALLBACK_USED)
    .map((step) => `${step.step}:${step.actualAgent}${step.fallbackUsed ? " (fallback)" : ""}`);
  const failed = steps
    .filter((step) => step.status === OMNI_PM_STATUS.FAILED)
    .map((step) => `${step.step}:${step.requestedAgent}`);

  if (finalStatus === OMNI_PM_STATUS.COMPLETED) {
    return `Omni PM completed in ${agentMode} mode. Successful steps: ${succeeded.join(", ")}.`;
  }

  if (finalStatus === OMNI_PM_STATUS.COMPLETED_WITH_ERRORS) {
    return `Omni PM completed with errors in ${agentMode} mode. Successful steps: ${succeeded.join(", ")}. Failed steps: ${failed.join(", ")}.`;
  }

  return `Omni PM failed in ${agentMode} mode. Failed steps: ${failed.join(", ")}.`;
}

module.exports = {
  createOmniPmService,
  shouldRunOpenClaw,
};
