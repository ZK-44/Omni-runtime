const { spawn } = require("node:child_process");
const { resolve } = require("node:path");
const { createAgentResult } = require("./models");
const { AgentCallError, AgentUnavailableError } = require("./errors");
const { OMNI_PM_STATUS } = require("../../../../packages/contracts/src");

function createDefaultAgentTools(options = {}) {
  const env = options.env || process.env;
  const runner = options.runner || createCommandRunner();
  const workspaceRoot = resolve(env.OMNI_WORKSPACE_ROOT || "D:\\muti_agentRunning");

  return {
    claude_code: createAgentTool({
      name: "claude_code",
      role: "planner_reviewer",
      timeoutSeconds: 90,
      maxRetries: 1,
      fallbackAgents: ["codex"],
      mockResultFactory: buildClaudeMockResult,
      realInvocationFactory: ({ prompt }) => ({
        command: env.CLAUDE_CODE_COMMAND || "claude",
        args: ["-p", prompt],
        env: buildChildEnv(env),
      }),
      runner,
      workspaceRoot,
    }),
    codex: createAgentTool({
      name: "codex",
      role: "implementer",
      timeoutSeconds: 120,
      maxRetries: 1,
      fallbackAgents: ["claude_code"],
      mockResultFactory: buildCodexMockResult,
      realInvocationFactory: ({ prompt }) => ({
        command: env.CODEX_COMMAND || "codex",
        args: ["exec", "--skip-git-repo-check", "-C", workspaceRoot, prompt],
        env: buildChildEnv(env),
      }),
      runner,
      workspaceRoot,
    }),
    openclaw: createAgentTool({
      name: "openclaw",
      role: "environment_checker",
      timeoutSeconds: 120,
      maxRetries: 1,
      fallbackAgents: ["codex"],
      mockResultFactory: buildOpenClawMockResult,
      realInvocationFactory: ({ prompt }) => ({
        command: env.OPENCLAW_COMMAND || "openclaw",
        args: [prompt],
        env: buildChildEnv(env),
      }),
      runner,
      workspaceRoot,
    }),
  };
}

function createAgentTool({
  name,
  role,
  timeoutSeconds,
  maxRetries,
  fallbackAgents,
  mockResultFactory,
  realInvocationFactory,
  runner,
  workspaceRoot,
}) {
  return {
    name,
    role,
    timeoutSeconds,
    maxRetries,
    fallbackAgents,
    async handler({ userTask, goal, context }) {
      maybeFail(name, context);

      const agentMode = normalizeAgentMode(context.agentMode);
      if (agentMode === "mock") {
        return buildMockResult({
          agentName: name,
          role,
          goal,
          userTask,
          resultText: mockResultFactory({ userTask, goal }),
        });
      }

      const prompt = buildPrompt({ agentName: name, goal, userTask });

      try {
        const command = realInvocationFactory({ prompt, goal, userTask, workspaceRoot, context });
        const commandResult = await runner(command, {
          cwd: workspaceRoot,
          timeoutMs: timeoutSeconds * 1000,
        });

        return createAgentResult({
          agent: name,
          role,
          goal,
          status: OMNI_PM_STATUS.SUCCESS,
          result: normalizeCommandOutput(commandResult),
          output: {
            provider: name,
            mode: "real",
            command: renderCommand(command),
            exitCode: commandResult.exitCode,
            stdout: commandResult.stdout,
            stderr: commandResult.stderr,
          },
        });
      } catch (error) {
        const normalizedError = normalizeRunnerError(error, name, context.stepName);
        if (agentMode === "hybrid" && normalizedError instanceof AgentUnavailableError) {
          return buildMockResult({
            agentName: name,
            role,
            goal,
            userTask,
            resultText: mockResultFactory({ userTask, goal }),
            fallbackReason: normalizedError.message,
          });
        }

        throw normalizedError;
      }
    },
  };
}

function buildPrompt({ agentName, goal, userTask }) {
  return [
    `Agent: ${agentName}`,
    `Goal: ${goal}`,
    `User task: ${userTask}`,
  ].join("\n");
}

function buildMockResult({ agentName, role, goal, userTask, resultText, fallbackReason = null }) {
  return createAgentResult({
    agent: agentName,
    role,
    goal,
    status: OMNI_PM_STATUS.SUCCESS,
    result: fallbackReason ? `${resultText}\n\nMock fallback reason: ${fallbackReason}` : resultText,
    output: {
      provider: agentName,
      mode: "mock",
      fallbackReason,
    },
  });
}

function maybeFail(agentName, context = {}) {
  const simulation = context.simulation || {};
  const failures = simulation.failures || {};
  const remainingFailures = Number(failures[agentName] || 0);
  if (remainingFailures < 1) {
    return;
  }

  failures[agentName] = remainingFailures - 1;
  throw new AgentCallError(`${agentName} simulated failure.`, {
    agentName,
    stepName: context.stepName,
  });
}

function normalizeAgentMode(agentMode) {
  if (agentMode === "real" || agentMode === "hybrid") {
    return agentMode;
  }
  return "mock";
}

function buildClaudeMockResult({ userTask, goal }) {
  if (goal.toLowerCase().includes("plan") || goal.includes("analysis")) {
    return `Claude Code mock plan: break "${userTask}" into implementation slices, acceptance criteria, and review checkpoints.`;
  }

  return `Claude Code mock review: inspect work related to "${userTask}" for regressions, missing tests, and edge cases.`;
}

function buildCodexMockResult({ userTask }) {
  return `Codex mock implementation: apply the requested changes for "${userTask}" and summarize touched files.`;
}

function buildOpenClawMockResult({ userTask }) {
  return `OpenClaw mock environment check: inspect browser, localhost services, and desktop workflows for "${userTask}".`;
}

function normalizeCommandOutput(commandResult) {
  const stdout = String(commandResult.stdout || "").trim();
  const stderr = String(commandResult.stderr || "").trim();
  if (stdout) {
    return stdout;
  }
  if (stderr) {
    return stderr;
  }
  return "Agent completed without textual output.";
}

function buildChildEnv(env) {
  const childEnv = { ...process.env };
  const passthroughKeys = [
    "CODEX_HOME",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "ALL_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "all_proxy",
    "no_proxy",
    "NODE_EXTRA_CA_CERTS",
    "SSL_CERT_FILE",
    "SSL_CERT_DIR",
    "REQUESTS_CA_BUNDLE",
  ];

  for (const key of passthroughKeys) {
    if (typeof env[key] === "string" && env[key] !== "") {
      childEnv[key] = env[key];
    }
  }

  if (!childEnv.CODEX_HOME && process.env.USERPROFILE) {
    childEnv.CODEX_HOME = `${process.env.USERPROFILE}\\.codex`;
  }

  return childEnv;
}

function normalizeRunnerError(error, agentName, stepName) {
  if (error instanceof AgentCallError || error instanceof AgentUnavailableError) {
    return error;
  }

  if (error && (error.code === "ENOENT" || /not recognized|not found/i.test(String(error.message || "")))) {
    return new AgentUnavailableError(`${agentName} command is not available in PATH.`, {
      agentName,
      stepName,
    });
  }

  if (error instanceof Error) {
    return new AgentCallError(error.message, {
      agentName,
      stepName,
    });
  }

  return new AgentCallError(String(error), {
    agentName,
    stepName,
  });
}

function renderCommand(command) {
  return [command.command, ...(command.args || [])].join(" ").trim();
}

function createCommandRunner() {
  return (command, options = {}) =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(command.command, command.args || [], {
        cwd: options.cwd,
        env: command.env || process.env,
        shell: false,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      let stdout = "";
      let stderr = "";
      let timeoutHandle = null;

      if (options.timeoutMs && options.timeoutMs > 0) {
        timeoutHandle = setTimeout(() => {
          child.kill();
          rejectPromise(new AgentCallError(`Command timed out after ${options.timeoutMs}ms.`, {
            agentName: command.command,
          }));
        }, options.timeoutMs);
      }

      child.stdout.on("data", (chunk) => {
        stdout += chunk.toString("utf8");
      });

      child.stderr.on("data", (chunk) => {
        stderr += chunk.toString("utf8");
      });

      child.on("error", (error) => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        rejectPromise(error);
      });

      child.on("close", (exitCode) => {
        if (timeoutHandle) {
          clearTimeout(timeoutHandle);
        }
        if (exitCode !== 0) {
          const error = new AgentCallError(`Command exited with code ${exitCode}.`, {
            agentName: command.command,
          });
          error.exitCode = exitCode;
          error.stdout = stdout;
          error.stderr = stderr;
          rejectPromise(error);
          return;
        }

        resolvePromise({
          exitCode,
          stdout,
          stderr,
        });
      });
    });
}

module.exports = {
  createDefaultAgentTools,
};
