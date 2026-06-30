const test = require("node:test");
const assert = require("node:assert/strict");
const { buildTrackedOutputSnapshot, createBullMqSchedulerService, createExecutionTracker, createInMemoryBullMq } = require("./index");
const { createInMemoryAuditService } = require("../../audit/src");
const { TASK_STATUS, ADAPTER_KIND } = require("../../contracts/src");
const { RbacError } = require("../../rbac/src");

async function waitForTaskStatus(service, taskId, expectedStatus) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const task = await service.getTask(taskId);
    if (task.status === expectedStatus) {
      return task;
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }

  throw new Error(`Timed out waiting for task ${taskId} to reach ${expectedStatus}.`);
}

test("scheduler routes task to selected adapter and records status audit trail", async () => {
  const auditService = createInMemoryAuditService();
  const seenAdapters = [];
  const service = createBullMqSchedulerService({
    bullmq: createInMemoryBullMq(),
    auditService,
    adapters: {
      [ADAPTER_KIND.OPENCLAW]: {
        async run(task) {
          seenAdapters.push(task.adapter);
          return { adapterRunId: "run-openclaw", output: { provider: "openclaw" } };
        },
      },
      [ADAPTER_KIND.CODEX]: {
        async run(task) {
          seenAdapters.push(task.adapter);
          return { adapterRunId: "run-codex", output: { provider: "codex" } };
        },
      },
      [ADAPTER_KIND.CLAUDE]: {
        async run(task) {
          seenAdapters.push(task.adapter);
          return { adapterRunId: "run-claude", output: { provider: "claude" } };
        },
      },
    },
  });

  try {
    const task = await service.createTask(
      { title: "adapter-selection", adapter: ADAPTER_KIND.CODEX },
      { userId: "user-1" },
    );
    const completedTask = await waitForTaskStatus(service, task.id, TASK_STATUS.SUCCEEDED);

    assert.equal(completedTask.status, TASK_STATUS.SUCCEEDED);
    assert.deepEqual(seenAdapters, [ADAPTER_KIND.CODEX]);
    assert.equal(completedTask.executions.length, 1);
    assert.equal(completedTask.executions[0].status, TASK_STATUS.SUCCEEDED);

    const taskEvents = auditService.events.filter(
      (event) => event.taskId === task.id && event.eventType === "scheduler.task.status.changed",
    );
    assert.deepEqual(
      taskEvents.map((event) => event.metadata.toStatus),
      [TASK_STATUS.PENDING, TASK_STATUS.RUNNING, TASK_STATUS.SUCCEEDED],
    );
  } finally {
    await service.close();
  }
});

test("scheduler authorizes adapter execution before run and writes audit on deny", async () => {
  const auditService = createInMemoryAuditService();
  let adapterRunCalled = false;
  const service = createBullMqSchedulerService({
    bullmq: createInMemoryBullMq(),
    auditService,
    rbacService: {
      async authorize(context) {
        if (context.resource === "adapter:codex") {
          await auditService.record({
            actorUserId: context.userId,
            taskId: context.taskId,
            taskExecutionId: context.taskExecutionId,
            eventType: "rbac.authorization.denied",
            message: "Access denied for permission adapter:codex:run.",
            metadata: {
              permission: "adapter:codex:run",
            },
          });
          throw new RbacError();
        }
      },
    },
    adapters: {
      [ADAPTER_KIND.CODEX]: {
        async run() {
          adapterRunCalled = true;
          return { adapterRunId: "should-not-run", output: { ok: true } };
        },
      },
    },
  });

  try {
    const task = await service.createTask(
      {
        title: "rbac-denied-task",
        adapter: ADAPTER_KIND.CODEX,
        maxAttempts: 1,
      },
      { userId: "user-1" },
    );
    const failedTask = await waitForTaskStatus(service, task.id, TASK_STATUS.FAILED);

    assert.equal(failedTask.status, TASK_STATUS.FAILED);
    assert.equal(adapterRunCalled, false);
    assert.equal(
      auditService.events.some((event) => event.eventType === "rbac.authorization.denied" && event.taskId === task.id),
      true,
    );
  } finally {
    await service.close();
  }
});

test("scheduler retries failed execution and succeeds on a later attempt", async () => {
  const auditService = createInMemoryAuditService();
  let attempts = 0;
  const service = createBullMqSchedulerService({
    bullmq: createInMemoryBullMq(),
    auditService,
    adapters: {
      [ADAPTER_KIND.CODEX]: {
        async run() {
          attempts += 1;
          if (attempts < 3) {
            throw new Error(`attempt-${attempts}-failed`);
          }

          return { adapterRunId: "run-3", output: { ok: true } };
        },
      },
    },
  });

  try {
    const task = await service.createTask(
      {
        title: "retry-task",
        adapter: ADAPTER_KIND.CODEX,
        maxAttempts: 3,
      },
      { userId: "user-1" },
    );
    const completedTask = await waitForTaskStatus(service, task.id, TASK_STATUS.SUCCEEDED);

    assert.equal(attempts, 3);
    assert.equal(completedTask.executions.length, 3);
    assert.deepEqual(
      completedTask.executions.map((execution) => execution.status),
      [TASK_STATUS.FAILED, TASK_STATUS.FAILED, TASK_STATUS.SUCCEEDED],
    );
    assert.equal(
      auditService.events.filter((event) => event.eventType === "scheduler.task.retry.scheduled").length,
      2,
    );
  } finally {
    await service.close();
  }
});

test("scheduler marks timed out task as TIMEOUT", async () => {
  const auditService = createInMemoryAuditService();
  const service = createBullMqSchedulerService({
    bullmq: createInMemoryBullMq(),
    auditService,
    adapters: {
      [ADAPTER_KIND.CLAUDE]: {
        async run() {
          await new Promise((resolve) => setTimeout(resolve, 30));
          return { adapterRunId: "late-run", output: { ok: true } };
        },
      },
    },
  });

  try {
    const task = await service.createTask(
      {
        title: "timeout-task",
        adapter: ADAPTER_KIND.CLAUDE,
        maxAttempts: 1,
        timeoutMs: 5,
      },
      { userId: "user-1" },
    );
    const timedOutTask = await waitForTaskStatus(service, task.id, TASK_STATUS.TIMEOUT);

    assert.equal(timedOutTask.status, TASK_STATUS.TIMEOUT);
    assert.equal(timedOutTask.executions[0].status, TASK_STATUS.TIMEOUT);
  } finally {
    await service.close();
  }
});

test("scheduler cancels pending task before adapter starts", async () => {
  const auditService = createInMemoryAuditService();
  let executed = false;
  const bullmq = createInMemoryBullMq({ autoProcess: false });
  const service = createBullMqSchedulerService({
    bullmq,
    auditService,
    adapters: {
      [ADAPTER_KIND.OPENCLAW]: {
        async run() {
          executed = true;
          return { adapterRunId: "run-cancelled", output: { ok: true } };
        },
      },
    },
  });

  try {
    const task = await service.createTask(
      {
        title: "cancel-task",
        adapter: ADAPTER_KIND.OPENCLAW,
      },
      { userId: "user-1" },
    );

    const cancelledTask = await service.cancelTask(task.id, { userId: "user-2" });
    assert.equal(cancelledTask.status, TASK_STATUS.CANCELLED);

    await new Promise((resolve) => setTimeout(resolve, 20));

    const fetchedTask = await service.getTask(task.id);
    assert.equal(fetchedTask.status, TASK_STATUS.CANCELLED);
    assert.equal(executed, false);
  } finally {
    await service.close();
  }
});

test("scheduler preserves Claude execution input fields on task records", async () => {
  const service = createBullMqSchedulerService({
    bullmq: createInMemoryBullMq({ autoProcess: false }),
  });

  try {
    const task = await service.createTask(
      {
        title: "claude-input-task",
        adapter: ADAPTER_KIND.CLAUDE,
        prompt: "Inspect the workspace",
        workspaceRoot: "D:\\muti_agentRunning",
        allowedTools: ["read_file", "edit_file"],
      },
      { userId: "user-1" },
    );

    assert.equal(task.prompt, "Inspect the workspace");
    assert.equal(task.workspaceRoot, "D:\\muti_agentRunning");
    assert.deepEqual(task.allowedTools, ["read_file", "edit_file"]);
  } finally {
    await service.close();
  }
});

test("scheduler stores tracked output on timeout and writes it to audit metadata", async () => {
  const auditService = createInMemoryAuditService();
  const service = createBullMqSchedulerService({
    bullmq: createInMemoryBullMq(),
    auditService,
    adapters: {
      [ADAPTER_KIND.CODEX]: {
        async run(task, execution, context) {
          context.executionTracker.update({
            adapter: ADAPTER_KIND.CODEX,
            action: "command",
            index: 0,
            command: "codex exec say ok",
            cwd: "D:\\muti_agentRunning",
            stdout: "partial stdout",
            stderr: "partial stderr",
            exitCode: null,
          });
          await new Promise((resolve) => setTimeout(resolve, 25));
          return { adapterRunId: "late-run", output: { unreachable: true } };
        },
      },
    },
  });

  try {
    const task = await service.createTask(
      {
        title: "timeout-with-output",
        adapter: ADAPTER_KIND.CODEX,
        maxAttempts: 1,
        timeoutMs: 5,
      },
      { userId: "user-1" },
    );
    const timedOutTask = await waitForTaskStatus(service, task.id, TASK_STATUS.TIMEOUT);

    assert.equal(timedOutTask.lastResult.stdout, "partial stdout");
    assert.equal(timedOutTask.lastResult.stderr, "partial stderr");
    assert.equal(timedOutTask.executions[0].outputPayload.timedOut, true);
    const timeoutAudit = auditService.events.find(
      (event) =>
        event.taskId === task.id &&
        event.eventType === "scheduler.task_execution.status.changed" &&
        event.metadata.toStatus === TASK_STATUS.TIMEOUT,
    );
    assert.equal(timeoutAudit.metadata.lastOutput.stdout, "partial stdout");
    assert.equal(timeoutAudit.metadata.lastOutput.stderr, "partial stderr");
  } finally {
    await service.close();
  }
});

test("execution tracker snapshot helper annotates timeout errors", () => {
  const tracker = createExecutionTracker();
  tracker.update({
    command: "codex exec say ok",
    stdout: "out",
    stderr: "err",
  });

  const snapshot = buildTrackedOutputSnapshot(tracker.snapshot, new Error("failed"));
  assert.equal(snapshot.stdout, "out");
  assert.equal(snapshot.stderr, "err");
  assert.equal(snapshot.timedOut, false);
});
