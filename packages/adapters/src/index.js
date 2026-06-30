const { ADAPTER_KIND } = require("../../contracts/src");
const { createInMemoryAuditService } = require("../../audit/src");
const { resolve, relative, isAbsolute } = require("node:path");
const { spawn } = require("node:child_process");

class AdapterExecutionError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "AdapterExecutionError";
    this.cause = options.cause;
  }
}

class AdapterTimeoutError extends Error {
  constructor(message, options = {}) {
    super(message);
    this.name = "AdapterTimeoutError";
    this.cause = options.cause;
  }
}

class AgentAdapter {
  constructor({ kind, auditService, executor } = {}) {
    if (!kind) {
      throw new Error("AgentAdapter kind is required.");
    }

    if (typeof executor !== "function") {
      throw new Error(`AgentAdapter executor for ${kind} is required.`);
    }

    this.kind = kind;
    this.auditService = auditService || createInMemoryAuditService();
    this.executor = executor;
  }

  async run(task, execution, context = {}) {
    await this.auditService.record({
      actorUserId: context.actorUserId || null,
      taskId: task.id,
      taskExecutionId: execution.id,
      eventType: "adapter.run.started",
      message: `${this.kind} adapter run started.`,
      metadata: {
        adapter: this.kind,
        attempt: execution.attempt,
      },
    });

    try {
      const rawResult = await this.executor(task, execution, context);
      const result = normalizeAgentResult(this.kind, task, execution, rawResult);

      await this.auditService.record({
        actorUserId: context.actorUserId || null,
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "adapter.run.succeeded",
        message: `${this.kind} adapter run succeeded.`,
        metadata: {
          adapter: this.kind,
          attempt: execution.attempt,
          adapterRunId: result.adapterRunId,
        },
      });

      return result;
    } catch (error) {
      const normalizedError = normalizeAdapterError(error, this.kind);

      await this.auditService.record({
        actorUserId: context.actorUserId || null,
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "adapter.run.failed",
        message: `${this.kind} adapter run failed.`,
        metadata: {
          adapter: this.kind,
          attempt: execution.attempt,
          errorMessage: normalizedError.message,
        },
      });

      throw normalizedError;
    }
  }
}

class OpenClawAdapter extends AgentAdapter {
  constructor(options = {}) {
    super({
      kind: ADAPTER_KIND.OPENCLAW,
      auditService: options.auditService,
      executor:
        options.executor ||
        (async (task, execution) => ({
          status: "completed",
          output: {
            message: `OpenClaw execution completed for ${task.title}.`,
            provider: ADAPTER_KIND.OPENCLAW,
          },
          usage: {
            attempt: execution.attempt,
          },
        })),
    });
  }
}

class CodexAdapter extends AgentAdapter {
  constructor(options = {}) {
    const auditService = options.auditService || createInMemoryAuditService();
    super({
      kind: ADAPTER_KIND.CODEX,
      auditService,
      executor: options.executor || createCodexMockExecutor(),
    });
    this.executorMode = options.executor ? "custom" : "mock";
    this.auditService = auditService;
  }
}

class ClaudeAdapter extends AgentAdapter {
  constructor(options = {}) {
    const auditService = options.auditService || createInMemoryAuditService();
    const executor = resolveClaudeExecutor({
      ...options,
      auditService,
    });
    super({
      kind: ADAPTER_KIND.CLAUDE,
      auditService,
      executor,
    });
    this.executorMode = options.executorMode || inferClaudeExecutorMode(options);
    this.auditService = auditService;
  }
}

function createDefaultAdapters(options = {}) {
  const auditService = options.auditService || createInMemoryAuditService();

  return {
    [ADAPTER_KIND.OPENCLAW]: new OpenClawAdapter({
      auditService,
      executor: options.executors && options.executors[ADAPTER_KIND.OPENCLAW],
    }),
    [ADAPTER_KIND.CODEX]: new CodexAdapter({
      auditService,
      executor:
        options.executors && options.executors[ADAPTER_KIND.CODEX]
          ? options.executors[ADAPTER_KIND.CODEX]
          : undefined,
    }),
    [ADAPTER_KIND.CLAUDE]: new ClaudeAdapter({
      auditService,
      executor: options.executors && options.executors[ADAPTER_KIND.CLAUDE],
    }),
  };
}

function createCodexMockExecutor() {
  return async (task, execution) => ({
    status: "completed",
    output: {
      message: `Codex mock execution completed for ${task.title}.`,
      provider: ADAPTER_KIND.CODEX,
    },
    usage: {
      attempt: execution.attempt,
      mode: "mock",
    },
    metadata: {
      executor: "mock",
    },
  });
}

function createClaudeMockExecutor() {
  return async (task, execution, context = {}) => {
    const input = normalizeClaudeInput(task, context);
    return {
      status: "completed",
      output: {
        message: `Claude mock execution completed for ${task.title}.`,
        provider: ADAPTER_KIND.CLAUDE,
        prompt: input.prompt,
        workspaceRoot: input.workspaceRoot,
        allowedTools: input.allowedTools,
      },
      usage: {
        attempt: execution.attempt,
        mode: "mock",
      },
      metadata: {
        executor: "mock",
      },
    };
  };
}

function resolveClaudeExecutor(options = {}) {
  if (typeof options.executor === "function") {
    return options.executor;
  }

  switch (options.executorMode) {
    case undefined:
    case null:
    case "mock":
      return createClaudeMockExecutor();
    case "claude-code":
      return createClaudeCodeExecutor(options);
    case "claude-agent-sdk":
      return createClaudeAgentSdkExecutor(options);
    default:
      throw new Error(`Unsupported Claude executorMode: ${options.executorMode}`);
  }
}

function inferClaudeExecutorMode(options = {}) {
  if (typeof options.executor === "function") {
    return "custom";
  }

  return options.executorMode || "mock";
}

function createClaudeCodeExecutor(options = {}) {
  return createClaudeToolingExecutor("claude-code", options);
}

function createClaudeAgentSdkExecutor(options = {}) {
  return createClaudeToolingExecutor("claude-agent-sdk", options);
}

function createClaudeToolingExecutor(executorName, options = {}) {
  const auditService = options.auditService || createInMemoryAuditService();
  const runtime = options.runtime;
  if (typeof runtime !== "function") {
    throw new Error(`${executorName} executor requires runtime.`);
  }

  return async (task, execution, context = {}) => {
    const input = normalizeClaudeInput(task, context, options.workspaceRoot);
    const invokeTool = createClaudeToolAuditor({
      auditService,
      task,
      execution,
      context,
      allowedTools: input.allowedTools,
      invoker: options.toolInvoker,
    });

    const runtimeResult = await runtime({
      task,
      execution,
      context,
      input,
      invokeTool,
    });

    return normalizeClaudeExecutorResult(runtimeResult, execution, executorName);
  };
}

function createCodexCliExecutor(options = {}) {
  const workspaceRoot = options.workspaceRoot;
  if (typeof workspaceRoot !== "string" || workspaceRoot.trim() === "") {
    throw new Error("Codex CLI executor requires workspaceRoot.");
  }

  const normalizedWorkspaceRoot = resolve(workspaceRoot);
  const auditService = options.auditService || createInMemoryAuditService();
  const runner = options.runner || createShellCommandRunner();
  const commandFactory = options.commandFactory || defaultCodexCommandFactory;
  const executorEnv = options.env || null;

  return async (task, execution, context = {}) => {
    const requestedCwd = context.cwd || task.cwd || normalizedWorkspaceRoot;
    const cwd = resolve(normalizedWorkspaceRoot, requestedCwd);
    ensurePathInsideWorkspace(normalizedWorkspaceRoot, cwd);

    const commands = normalizeCodexCommands(commandFactory(task, execution, context));
    const commandResults = [];

    for (let index = 0; index < commands.length; index += 1) {
      const command = commands[index];
      const renderedCommand = renderCommand(command);
      const latestSnapshot = {
        adapter: ADAPTER_KIND.CODEX,
        action: "command",
        index,
        command: renderedCommand,
        cwd,
        stdout: "",
        stderr: "",
        exitCode: null,
      };
      const publishSnapshot = () => {
        if (context.executionTracker && typeof context.executionTracker.update === "function") {
          context.executionTracker.update({ ...latestSnapshot });
        }
      };

      await auditService.record({
        actorUserId: context.actorUserId || null,
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "adapter.codex.command.before",
        message: "Codex CLI command execution starting.",
        metadata: {
          adapter: ADAPTER_KIND.CODEX,
          action: "command",
          result: "starting",
          index,
          command: renderedCommand,
          cwd,
        },
      });

      try {
        assertSafeCommand(renderedCommand);
        const commandResult = await runner(command, {
          cwd,
          env: executorEnv,
          onStderr(chunk) {
            latestSnapshot.stderr += chunk;
            publishSnapshot();
          },
          onStdout(chunk) {
            latestSnapshot.stdout += chunk;
            publishSnapshot();
          },
          workspaceRoot: normalizedWorkspaceRoot,
          task,
          execution,
          context,
        });
        latestSnapshot.stdout = commandResult.stdout;
        latestSnapshot.stderr = commandResult.stderr;
        latestSnapshot.exitCode = commandResult.exitCode;
        publishSnapshot();
        commandResults.push(commandResult);

        await auditService.record({
          actorUserId: context.actorUserId || null,
          taskId: task.id,
          taskExecutionId: execution.id,
          eventType: "adapter.codex.command.after",
          message: "Codex CLI command execution finished.",
          metadata: {
            adapter: ADAPTER_KIND.CODEX,
            action: "command",
            result: commandResult.exitCode === 0 ? "succeeded" : "failed",
            index,
            command: renderedCommand,
            cwd,
            exitCode: commandResult.exitCode,
            stderr: commandResult.stderr,
            stdout: commandResult.stdout,
          },
        });

        if (commandResult.exitCode !== 0) {
          throw new AdapterExecutionError(`Codex CLI command failed with exit code ${commandResult.exitCode}.`);
        }
      } catch (error) {
        latestSnapshot.exitCode = typeof error.exitCode === "number" ? error.exitCode : latestSnapshot.exitCode;
        if (typeof error.stdout === "string" && error.stdout !== "") {
          latestSnapshot.stdout = error.stdout;
        }
        if (typeof error.stderr === "string" && error.stderr !== "") {
          latestSnapshot.stderr = error.stderr;
        }
        publishSnapshot();
        await auditService.record({
          actorUserId: context.actorUserId || null,
          taskId: task.id,
          taskExecutionId: execution.id,
          eventType: "adapter.codex.command.after",
          message: "Codex CLI command execution finished.",
          metadata: {
            adapter: ADAPTER_KIND.CODEX,
            action: "command",
            result: "failed",
            index,
            command: renderedCommand,
            cwd,
            errorMessage: error instanceof Error ? error.message : String(error),
            stderr: latestSnapshot.stderr,
            stdout: latestSnapshot.stdout,
          },
        });
        throw error;
      }
    }

    return {
      status: "completed",
      output: {
        provider: ADAPTER_KIND.CODEX,
        mode: "cli",
        commands: commandResults,
      },
      usage: {
        attempt: execution.attempt,
        mode: "cli",
        commandCount: commandResults.length,
      },
      metadata: {
        executor: "cli",
        cwd,
      },
    };
  };
}

function getAdapter(adapters, kind) {
  const adapter = adapters[kind];
  if (!adapter) {
    throw new AdapterExecutionError(`Adapter ${kind} is not registered.`);
  }

  if (typeof adapter.run !== "function") {
    throw new AdapterExecutionError(`Adapter ${kind} must implement run(task, execution, context).`);
  }

  return adapter;
}

function normalizeAgentResult(kind, task, execution, rawResult) {
  if (rawResult === null || rawResult === undefined || typeof rawResult !== "object" || Array.isArray(rawResult)) {
    throw new AdapterExecutionError(`${kind} adapter must return an object AgentResult.`);
  }

  return {
    adapter: kind,
    adapterRunId: rawResult.adapterRunId || `${task.id}:${String(kind).toLowerCase()}:${execution.attempt}`,
    status: rawResult.status || "completed",
    output: Object.prototype.hasOwnProperty.call(rawResult, "output") ? rawResult.output : rawResult,
    metadata: rawResult.metadata || null,
    usage: rawResult.usage || null,
  };
}

function normalizeClaudeInput(task, context = {}, defaultWorkspaceRoot) {
  const prompt = [task && task.prompt, task && task.description, task && task.title]
    .find((value) => typeof value === "string" && value.trim() !== "");
  if (!prompt) {
    throw new AdapterExecutionError("Claude executor requires task prompt.");
  }

  const workspaceRoot = context.workspaceRoot || task.workspaceRoot || defaultWorkspaceRoot || null;
  if (workspaceRoot !== null && (typeof workspaceRoot !== "string" || workspaceRoot.trim() === "")) {
    throw new AdapterExecutionError("Claude executor workspaceRoot must be a non-empty string when provided.");
  }

  const allowedTools = normalizeAllowedTools(context.allowedTools || task.allowedTools || []);

  return {
    prompt: prompt.trim(),
    workspaceRoot: workspaceRoot ? workspaceRoot.trim() : null,
    allowedTools,
  };
}

function normalizeAllowedTools(allowedTools) {
  if (!Array.isArray(allowedTools)) {
    throw new AdapterExecutionError("Claude executor allowedTools must be an array.");
  }

  return allowedTools.map((toolName) => {
    if (typeof toolName !== "string" || toolName.trim() === "") {
      throw new AdapterExecutionError("Claude executor allowedTools entries must be non-empty strings.");
    }

    return toolName.trim();
  });
}

function createClaudeToolAuditor({ auditService, task, execution, context, allowedTools, invoker }) {
  return async (toolName, toolInput = {}) => {
    await auditService.record({
      actorUserId: context.actorUserId || null,
      taskId: task.id,
      taskExecutionId: execution.id,
      eventType: "adapter.claude.tool.before",
      message: "Claude tool call starting.",
      metadata: {
        adapter: ADAPTER_KIND.CLAUDE,
        action: "tool_call",
        result: "starting",
        toolName,
        toolInput,
      },
    });

    if (!allowedTools.includes(toolName)) {
      await auditService.record({
        actorUserId: context.actorUserId || null,
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "adapter.claude.tool.after",
        message: "Claude tool call finished.",
        metadata: {
          adapter: ADAPTER_KIND.CLAUDE,
          action: "tool_call",
          result: "failed",
          toolName,
          toolInput,
          errorMessage: `Claude executor tool ${toolName} is not allowed.`,
        },
      });
      throw new AdapterExecutionError(`Claude executor tool ${toolName} is not allowed.`);
    }

    try {
      const toolOutput = invoker ? await invoker(toolName, toolInput, { task, execution, context }) : null;
      await auditService.record({
        actorUserId: context.actorUserId || null,
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "adapter.claude.tool.after",
        message: "Claude tool call finished.",
        metadata: {
          adapter: ADAPTER_KIND.CLAUDE,
          action: "tool_call",
          result: "succeeded",
          toolName,
          toolInput,
          toolOutput,
        },
      });
      return toolOutput;
    } catch (error) {
      await auditService.record({
        actorUserId: context.actorUserId || null,
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "adapter.claude.tool.after",
        message: "Claude tool call finished.",
        metadata: {
          adapter: ADAPTER_KIND.CLAUDE,
          action: "tool_call",
          result: "failed",
          toolName,
          toolInput,
          errorMessage: error instanceof Error ? error.message : String(error),
        },
      });
      throw error;
    }
  };
}

function normalizeClaudeExecutorResult(result, execution, executorName) {
  if (!result || typeof result !== "object" || Array.isArray(result)) {
    throw new AdapterExecutionError(`Claude ${executorName} executor must return an object.`);
  }

  return {
    status: result.status || "completed",
    output: Object.prototype.hasOwnProperty.call(result, "output") ? result.output : result,
    usage: {
      attempt: execution.attempt,
      mode: executorName,
      ...(result.usage || {}),
    },
    metadata: {
      executor: executorName,
      ...(result.metadata || {}),
    },
    adapterRunId: result.adapterRunId,
  };
}

function normalizeCodexCommands(commands) {
  if (!Array.isArray(commands) || commands.length === 0) {
    throw new AdapterExecutionError("Codex CLI executor requires at least one command.");
  }

  return commands.map((command) => {
    if (typeof command === "string") {
      return { command, args: [], shell: true };
    }

    if (!command || typeof command !== "object" || Array.isArray(command)) {
      throw new AdapterExecutionError("Codex CLI command must be a string or object.");
    }

    if (typeof command.command !== "string" || command.command.trim() === "") {
      throw new AdapterExecutionError("Codex CLI command.command is required.");
    }

    return {
      command: command.command.trim(),
      args: Array.isArray(command.args) ? command.args.map((value) => String(value)) : [],
      shell: command.shell === true,
    };
  });
}

function defaultCodexCommandFactory(task) {
  if (task && Array.isArray(task.commands)) {
    return task.commands;
  }

  if (task && task.metadata && Array.isArray(task.metadata.commands)) {
    return task.metadata.commands;
  }

  throw new AdapterExecutionError("Codex CLI task must define commands or metadata.commands.");
}

function ensurePathInsideWorkspace(workspaceRoot, cwd) {
  const relativePath = relative(workspaceRoot, cwd);
  if (
    relativePath === "" ||
    (!relativePath.startsWith("..") && !isAbsolute(relativePath))
  ) {
    return;
  }

  throw new AdapterExecutionError("Codex CLI executor cwd must stay inside workspaceRoot.");
}

function assertSafeCommand(renderedCommand) {
  const normalized = renderedCommand.toLowerCase();
  const blockedPatterns = [
    /\brm\s+-rf\b/,
    /\bdel\s+\/s\b/,
    /\bformat(?:\.com)?\b/,
    /\bmkfs(?:\.[a-z0-9]+)?\b/,
    /(^|[\\/ ])\.env($|[. "'`\\/])/,
    /\btype\s+\.env\b/,
    /\bcat\s+\.env\b/,
    /\bget-content\s+\.env\b/,
  ];

  for (const pattern of blockedPatterns) {
    if (pattern.test(normalized)) {
      throw new AdapterExecutionError(`Blocked unsafe Codex CLI command: ${renderedCommand}`);
    }
  }
}

function renderCommand(command) {
  return [command.command, ...command.args].join(" ").trim();
}

function createShellCommandRunner() {
  return (command, options = {}) =>
    new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(command.command, command.args, {
        cwd: options.cwd,
        env: options.env || process.env,
        shell: command.shell === true,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      });
      let stdout = "";
      let stderr = "";

      child.stdout.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stdout += text;
        if (typeof options.onStdout === "function") {
          options.onStdout(text);
        }
      });
      child.stderr.on("data", (chunk) => {
        const text = chunk.toString("utf8");
        stderr += text;
        if (typeof options.onStderr === "function") {
          options.onStderr(text);
        }
      });
      child.on("error", (error) => {
        const wrappedError = new AdapterExecutionError(`Codex CLI command failed to start: ${error.message}`, { cause: error });
        wrappedError.stdout = stdout;
        wrappedError.stderr = stderr;
        rejectPromise(wrappedError);
      });
      child.on("close", (exitCode) => {
        resolvePromise({
          command: renderCommand(command),
          exitCode,
          stdout,
          stderr,
        });
      });
    });
}

function normalizeAdapterError(error, kind) {
  if (error instanceof AdapterTimeoutError) {
    return error;
  }

  if (error instanceof AdapterExecutionError) {
    return error;
  }

  if (error instanceof Error) {
    return new AdapterExecutionError(`${kind} adapter execution failed: ${error.message}`, { cause: error });
  }

  return new AdapterExecutionError(`${kind} adapter execution failed: ${String(error)}`);
}

module.exports = {
  AgentAdapter,
  AdapterExecutionError,
  AdapterTimeoutError,
  OpenClawAdapter,
  CodexAdapter,
  ClaudeAdapter,
  assertSafeCommand,
  createClaudeAgentSdkExecutor,
  createClaudeCodeExecutor,
  createClaudeMockExecutor,
  createCodexCliExecutor,
  createCodexMockExecutor,
  createDefaultAdapters,
  ensurePathInsideWorkspace,
  getAdapter,
  inferClaudeExecutorMode,
  normalizeAgentResult,
  normalizeClaudeInput,
  normalizeCodexCommands,
  renderCommand,
  resolveClaudeExecutor,
};
