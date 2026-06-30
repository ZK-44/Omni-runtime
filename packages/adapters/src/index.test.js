const test = require("node:test");
const assert = require("node:assert/strict");
const {
  AgentAdapter,
  AdapterExecutionError,
  AdapterTimeoutError,
  OpenClawAdapter,
  CodexAdapter,
  ClaudeAdapter,
  createClaudeAgentSdkExecutor,
  createClaudeCodeExecutor,
  createCodexCliExecutor,
  createDefaultAdapters,
  ensurePathInsideWorkspace,
  getAdapter,
  inferClaudeExecutorMode,
  normalizeClaudeInput,
  resolveClaudeExecutor,
} = require("./index");
const { createInMemoryAuditService } = require("../../audit/src");
const { ADAPTER_KIND } = require("../../contracts/src");

function createFixture() {
  return {
    task: {
      id: "task-1",
      title: "demo task",
      adapter: ADAPTER_KIND.CODEX,
    },
    execution: {
      id: "execution-1",
      attempt: 1,
    },
  };
}

test("AgentAdapter run returns normalized AgentResult and writes audit", async () => {
  const auditService = createInMemoryAuditService();
  const adapter = new AgentAdapter({
    kind: ADAPTER_KIND.OPENCLAW,
    auditService,
    executor: async () => ({
      output: { ok: true },
      metadata: { source: "unit-test" },
    }),
  });
  const { task, execution } = createFixture();

  const result = await adapter.run({ ...task, adapter: ADAPTER_KIND.OPENCLAW }, execution, {
    actorUserId: "user-1",
  });

  assert.deepEqual(result, {
    adapter: ADAPTER_KIND.OPENCLAW,
    adapterRunId: "task-1:openclaw:1",
    status: "completed",
    output: { ok: true },
    metadata: { source: "unit-test" },
    usage: null,
  });
  assert.deepEqual(
    auditService.events.map((event) => event.eventType),
    ["adapter.run.started", "adapter.run.succeeded"],
  );
});

test("OpenClawAdapter, CodexAdapter, and ClaudeAdapter all return unified AgentResult", async () => {
  const auditService = createInMemoryAuditService();
  const adapters = [
    new OpenClawAdapter({ auditService }),
    new CodexAdapter({ auditService }),
    new ClaudeAdapter({ auditService }),
  ];
  const { task, execution } = createFixture();

  for (const adapter of adapters) {
    const result = await adapter.run({ ...task, adapter: adapter.kind }, execution);
    assert.equal(result.adapter, adapter.kind);
    assert.equal(typeof result.adapterRunId, "string");
    assert.equal(result.status, "completed");
    assert.equal(result.output.provider, adapter.kind);
  }
});

test("CodexAdapter defaults to mock executor", async () => {
  const adapter = new CodexAdapter();
  const { task, execution } = createFixture();

  const result = await adapter.run(task, execution);

  assert.equal(result.output.provider, ADAPTER_KIND.CODEX);
  assert.equal(result.usage.mode, "mock");
  assert.equal(result.metadata.executor, "mock");
});

test("ClaudeAdapter defaults to mock executor with normalized input", async () => {
  const adapter = new ClaudeAdapter();
  const { execution } = createFixture();

  const result = await adapter.run(
    {
      id: "task-claude-1",
      title: "Claude title",
      description: "Claude prompt",
      adapter: ADAPTER_KIND.CLAUDE,
      workspaceRoot: "D:\\muti_agentRunning",
      allowedTools: ["read_file", "edit_file"],
    },
    execution,
  );

  assert.equal(result.output.provider, ADAPTER_KIND.CLAUDE);
  assert.equal(result.output.prompt, "Claude prompt");
  assert.equal(result.output.workspaceRoot, "D:\\muti_agentRunning");
  assert.deepEqual(result.output.allowedTools, ["read_file", "edit_file"]);
  assert.equal(result.usage.mode, "mock");
  assert.equal(result.metadata.executor, "mock");
});

test("ClaudeAdapter supports executorMode selection for reserved runtimes", async () => {
  const auditService = createInMemoryAuditService();
  const adapter = new ClaudeAdapter({
    auditService,
    executorMode: "claude-code",
    runtime: async ({ input, invokeTool }) => {
      const toolOutput = await invokeTool("read_file", { path: "README.md" });
      return {
        output: {
          provider: ADAPTER_KIND.CLAUDE,
          prompt: input.prompt,
          toolOutput,
        },
      };
    },
    toolInvoker: async (toolName, payload) => ({
      toolName,
      payload,
    }),
  });
  const { execution } = createFixture();

  const result = await adapter.run(
    {
      id: "task-claude-mode-1",
      prompt: "Read the repo",
      adapter: ADAPTER_KIND.CLAUDE,
      allowedTools: ["read_file"],
    },
    execution,
  );

  assert.equal(adapter.executorMode, "claude-code");
  assert.equal(result.metadata.executor, "claude-code");
  assert.equal(result.output.prompt, "Read the repo");
  assert.deepEqual(result.output.toolOutput, {
    toolName: "read_file",
    payload: { path: "README.md" },
  });
});

test("CodexAdapter mock and ClaudeAdapter mock write failure audit and raise AdapterExecutionError", async () => {
  const auditService = createInMemoryAuditService();
  const codexAdapter = new CodexAdapter({
    auditService,
    executor: async () => {
      throw new Error("mock failure");
    },
  });
  const claudeAdapter = new ClaudeAdapter({
    auditService,
    executor: async () => {
      throw "plain failure";
    },
  });
  const { task, execution } = createFixture();

  await assert.rejects(() => codexAdapter.run(task, execution), AdapterExecutionError);
  await assert.rejects(() => claudeAdapter.run({ ...task, adapter: ADAPTER_KIND.CLAUDE }, execution), AdapterExecutionError);

  assert.equal(
    auditService.events.filter((event) => event.eventType === "adapter.run.failed").length,
    2,
  );
});

test("createDefaultAdapters registers all supported adapters and getAdapter enforces run interface", async () => {
  const auditService = createInMemoryAuditService();
  const adapters = createDefaultAdapters({ auditService });

  assert.ok(getAdapter(adapters, ADAPTER_KIND.OPENCLAW) instanceof OpenClawAdapter);
  assert.ok(getAdapter(adapters, ADAPTER_KIND.CODEX) instanceof CodexAdapter);
  assert.ok(getAdapter(adapters, ADAPTER_KIND.CLAUDE) instanceof ClaudeAdapter);

  assert.throws(
    () => getAdapter({ BROKEN: {} }, "BROKEN"),
    /must implement run/,
  );
});

test("AdapterTimeoutError is preserved and still audited as failure", async () => {
  const auditService = createInMemoryAuditService();
  const adapter = new CodexAdapter({
    auditService,
    executor: async () => {
      throw new AdapterTimeoutError("timed out");
    },
  });
  const { task, execution } = createFixture();

  await assert.rejects(() => adapter.run(task, execution), AdapterTimeoutError);
  assert.equal(auditService.events.at(-1).eventType, "adapter.run.failed");
});

test("Claude Code executor normalizes input, writes tool audits, and returns AgentResult", async () => {
  const auditService = createInMemoryAuditService();
  const seen = [];
  const executor = createClaudeCodeExecutor({
    auditService,
    toolInvoker: async (toolName, toolInput) => {
      seen.push([toolName, toolInput]);
      return { ok: true, toolName };
    },
    runtime: async ({ input, invokeTool }) => {
      const toolOutput = await invokeTool("read_file", { path: "README.md" });
      return {
        output: {
          provider: ADAPTER_KIND.CLAUDE,
          prompt: input.prompt,
          workspaceRoot: input.workspaceRoot,
          allowedTools: input.allowedTools,
          toolOutput,
        },
        usage: {
          tokens: 42,
        },
      };
    },
  });
  const adapter = new ClaudeAdapter({ auditService, executor });
  const { execution } = createFixture();

  const result = await adapter.run(
    {
      id: "task-claude-code-1",
      title: "ignored title",
      prompt: "Summarize the repo",
      adapter: ADAPTER_KIND.CLAUDE,
      workspaceRoot: "D:\\muti_agentRunning",
      allowedTools: ["read_file"],
    },
    execution,
    {
      actorUserId: "user-1",
    },
  );

  assert.equal(result.adapter, ADAPTER_KIND.CLAUDE);
  assert.equal(result.output.prompt, "Summarize the repo");
  assert.equal(result.output.workspaceRoot, "D:\\muti_agentRunning");
  assert.deepEqual(result.output.allowedTools, ["read_file"]);
  assert.equal(result.usage.mode, "claude-code");
  assert.equal(result.metadata.executor, "claude-code");
  assert.deepEqual(seen, [["read_file", { path: "README.md" }]]);
  assert.deepEqual(
    auditService.events
      .filter((event) => event.eventType.startsWith("adapter.claude.tool."))
      .map((event) => [event.eventType, event.metadata.result, event.metadata.toolName]),
    [
      ["adapter.claude.tool.before", "starting", "read_file"],
      ["adapter.claude.tool.after", "succeeded", "read_file"],
    ],
  );
});

test("Claude Agent SDK executor supports unified output and failing tool audits", async () => {
  const auditService = createInMemoryAuditService();
  const executor = createClaudeAgentSdkExecutor({
    auditService,
    toolInvoker: async () => {
      throw new Error("tool exploded");
    },
    runtime: async ({ invokeTool }) => {
      await invokeTool("edit_file", { path: "notes.md" });
      return {
        output: { unreachable: true },
      };
    },
  });
  const adapter = new ClaudeAdapter({ auditService, executor });
  const { execution } = createFixture();

  await assert.rejects(
    () =>
      adapter.run(
        {
          id: "task-claude-sdk-1",
          description: "Fix the file",
          adapter: ADAPTER_KIND.CLAUDE,
          workspaceRoot: "D:\\muti_agentRunning",
          allowedTools: ["edit_file"],
        },
        execution,
      ),
    AdapterExecutionError,
  );

  assert.deepEqual(
    auditService.events
      .filter((event) => event.eventType.startsWith("adapter.claude.tool."))
      .map((event) => [event.eventType, event.metadata.result, event.metadata.toolName]),
    [
      ["adapter.claude.tool.before", "starting", "edit_file"],
      ["adapter.claude.tool.after", "failed", "edit_file"],
    ],
  );
});

test("Claude tool auditing rejects disallowed tools", async () => {
  const auditService = createInMemoryAuditService();
  const executor = createClaudeCodeExecutor({
    auditService,
    runtime: async ({ invokeTool }) => {
      await invokeTool("shell", { command: "dir" });
      return {
        output: { unreachable: true },
      };
    },
  });
  const adapter = new ClaudeAdapter({ auditService, executor });
  const { execution } = createFixture();

  await assert.rejects(
    () =>
      adapter.run(
        {
          id: "task-claude-block-1",
          prompt: "Run shell",
          adapter: ADAPTER_KIND.CLAUDE,
          workspaceRoot: "D:\\muti_agentRunning",
          allowedTools: ["read_file"],
        },
        execution,
      ),
    /not allowed/,
  );

  assert.deepEqual(
    auditService.events
      .filter((event) => event.eventType.startsWith("adapter.claude.tool."))
      .map((event) => [event.eventType, event.metadata.result, event.metadata.toolName]),
    [
      ["adapter.claude.tool.before", "starting", "shell"],
      ["adapter.claude.tool.after", "failed", "shell"],
    ],
  );
});

test("normalizeClaudeInput unifies prompt, workspaceRoot, and allowedTools", () => {
  assert.deepEqual(
    normalizeClaudeInput(
      {
        title: "fallback title",
        description: "primary prompt",
        workspaceRoot: "D:\\muti_agentRunning",
        allowedTools: ["read_file", "edit_file"],
      },
      {},
    ),
    {
      prompt: "primary prompt",
      workspaceRoot: "D:\\muti_agentRunning",
      allowedTools: ["read_file", "edit_file"],
    },
  );

  assert.throws(
    () => normalizeClaudeInput({ title: "x", allowedTools: "bad" }, {}),
    /allowedTools must be an array/,
  );
});

test("resolveClaudeExecutor and inferClaudeExecutorMode keep mock as default", async () => {
  const mockExecutor = resolveClaudeExecutor({});
  assert.equal(typeof mockExecutor, "function");
  assert.equal(inferClaudeExecutorMode({}), "mock");
  assert.equal(inferClaudeExecutorMode({ executor: async () => ({ output: {} }) }), "custom");

  assert.throws(
    () =>
      resolveClaudeExecutor({
        executorMode: "claude-code",
      }),
    /requires runtime/,
  );
});

test("Codex CLI executor writes audit before and after each command", async () => {
  const auditService = createInMemoryAuditService();
  const executor = createCodexCliExecutor({
    workspaceRoot: "D:\\muti_agentRunning",
    auditService,
    runner: async (command, options) => ({
      command: `${command.command} ${command.args.join(" ")}`.trim(),
      exitCode: 0,
      stdout: options.cwd,
      stderr: "",
    }),
  });
  const adapter = new CodexAdapter({ auditService, executor });
  const { task, execution } = createFixture();

  const result = await adapter.run(
    {
      ...task,
      commands: [
        { command: "codex", args: ["exec", "--task", "demo"] },
        { command: "codex", args: ["status"] },
      ],
    },
    execution,
    {
      actorUserId: "user-1",
      cwd: "D:\\muti_agentRunning\\packages",
    },
  );

  assert.equal(result.usage.mode, "cli");
  assert.equal(result.output.commands.length, 2);
  assert.deepEqual(
    auditService.events
      .filter((event) => event.eventType.startsWith("adapter.codex.command."))
      .map((event) => [event.eventType, event.metadata.result]),
    [
      ["adapter.codex.command.before", "starting"],
      ["adapter.codex.command.after", "succeeded"],
      ["adapter.codex.command.before", "starting"],
      ["adapter.codex.command.after", "succeeded"],
    ],
  );
});

test("Codex CLI executor streams stdout and stderr into execution tracker", async () => {
  const auditService = createInMemoryAuditService();
  const snapshots = [];
  const executor = createCodexCliExecutor({
    workspaceRoot: "D:\\muti_agentRunning",
    auditService,
    runner: async (command, options) => {
      options.onStdout("partial stdout");
      options.onStderr("partial stderr");
      return {
        command: `${command.command} ${command.args.join(" ")}`.trim(),
        exitCode: 0,
        stdout: "partial stdout",
        stderr: "partial stderr",
      };
    },
  });
  const adapter = new CodexAdapter({ auditService, executor });
  const { task, execution } = createFixture();

  const result = await adapter.run(
    {
      ...task,
      commands: [{ command: "codex", args: ["exec", "say ok"] }],
    },
    execution,
    {
      executionTracker: {
        update(snapshot) {
          snapshots.push(snapshot);
        },
      },
    },
  );

  assert.equal(result.output.commands[0].stdout, "partial stdout");
  assert.equal(result.output.commands[0].stderr, "partial stderr");
  assert.equal(snapshots.at(-1).stdout, "partial stdout");
  assert.equal(snapshots.at(-1).stderr, "partial stderr");
});

test("Codex CLI executor blocks unsafe commands and .env reads", async () => {
  const auditService = createInMemoryAuditService();
  const executor = createCodexCliExecutor({
    workspaceRoot: "D:\\muti_agentRunning",
    auditService,
    runner: async () => ({
      command: "unexpected",
      exitCode: 0,
      stdout: "",
      stderr: "",
    }),
  });
  const adapter = new CodexAdapter({ auditService, executor });
  const { task, execution } = createFixture();

  await assert.rejects(
    () =>
      adapter.run(
        {
          ...task,
          commands: ["rm -rf ."],
        },
        execution,
      ),
    /Blocked unsafe Codex CLI command/,
  );

  await assert.rejects(
    () =>
      adapter.run(
        {
          ...task,
          commands: ["Get-Content .env"],
        },
        execution,
      ),
    /Blocked unsafe Codex CLI command/,
  );

  assert.deepEqual(
    auditService.events
      .filter((event) => event.eventType.startsWith("adapter.codex.command."))
      .map((event) => [event.eventType, event.metadata.result]),
    [
      ["adapter.codex.command.before", "starting"],
      ["adapter.codex.command.after", "failed"],
      ["adapter.codex.command.before", "starting"],
      ["adapter.codex.command.after", "failed"],
    ],
  );
});

test("Codex CLI executor rejects cwd outside workspaceRoot", async () => {
  const auditService = createInMemoryAuditService();
  const executor = createCodexCliExecutor({
    workspaceRoot: "D:\\muti_agentRunning",
    auditService,
    runner: async () => ({
      command: "codex status",
      exitCode: 0,
      stdout: "",
      stderr: "",
    }),
  });
  const adapter = new CodexAdapter({ auditService, executor });
  const { task, execution } = createFixture();

  await assert.rejects(
    () =>
      adapter.run(
        {
          ...task,
          commands: [{ command: "codex", args: ["status"] }],
        },
        execution,
        { cwd: "D:\\outside" },
      ),
    /cwd must stay inside workspaceRoot/,
  );
});

test("workspace path guard allows child paths and rejects parent traversal", () => {
  assert.doesNotThrow(() =>
    ensurePathInsideWorkspace("D:\\muti_agentRunning", "D:\\muti_agentRunning\\packages\\adapters"),
  );
  assert.throws(
    () => ensurePathInsideWorkspace("D:\\muti_agentRunning", "D:\\muti_agentRunning\\..\\Windows"),
    /workspaceRoot/,
  );
});
