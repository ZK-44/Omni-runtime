const test = require("node:test");
const assert = require("node:assert/strict");
const { GatewayService } = require("./gateway-service");
const { RbacError } = require("../../../packages/rbac/src");

test("GatewayService createTask enforces RBAC before audit and scheduler", async () => {
  const calls = [];
  let scheduledInput;
  const service = new GatewayService({
    rbacService: {
      async authorize(context) {
        calls.push(["rbac", context.action]);
      },
    },
    auditService: {
      async record(event) {
        calls.push(["audit", event.eventType]);
      },
    },
    schedulerService: {
      async createTask(input, context) {
        scheduledInput = input;
        calls.push(["scheduler", input.title, context.userId]);
        return { id: "task-1", status: "PENDING", ...input };
      },
    },
  });

  const task = await service.createTask(
    { userId: "user-1", roles: ["task:manage"] },
    {
      title: "demo",
      agentKind: "CODEX",
      prompt: "Summarize the issue",
      workspaceRoot: "D:\\muti_agentRunning",
      allowedTools: ["read_file"],
    },
  );

  assert.equal(task.id, "task-1");
  assert.deepEqual(scheduledInput, {
    title: "demo",
    adapter: "CODEX",
    agentKind: "CODEX",
    description: undefined,
    prompt: "Summarize the issue",
    priority: undefined,
    maxAttempts: undefined,
    timeoutMs: undefined,
    workspaceRoot: "D:\\muti_agentRunning",
    allowedTools: ["read_file"],
  });
  assert.deepEqual(calls, [
    ["rbac", "create"],
    ["audit", "gateway.task.create.requested"],
    ["scheduler", "demo", "user-1"],
  ]);
});

test("GatewayService stops before audit when RBAC rejects", async () => {
  let audited = false;
  let scheduled = false;
  const service = new GatewayService({
    rbacService: {
      async authorize() {
        throw new RbacError();
      },
    },
    auditService: {
      async record() {
        audited = true;
      },
    },
    schedulerService: {
      async createTask() {
        scheduled = true;
      },
    },
  });

  await assert.rejects(
    () =>
      service.createTask(
        { userId: "user-1", roles: [] },
        { title: "demo", agentKind: "CODEX" },
      ),
    { name: "RbacError" },
  );

  assert.equal(audited, false);
  assert.equal(scheduled, false);
});

test("GatewayService getTask and cancelTask follow the same order", async () => {
  const calls = [];
  const service = new GatewayService({
    rbacService: {
      async authorize(context) {
        calls.push(["rbac", context.action, context.taskId]);
      },
    },
    auditService: {
      async record(event) {
        calls.push(["audit", event.eventType, event.metadata.taskId]);
      },
    },
    schedulerService: {
      async getTask(taskId) {
        calls.push(["scheduler:get", taskId]);
        return { id: taskId, status: "PENDING" };
      },
      async cancelTask(taskId) {
        calls.push(["scheduler:cancel", taskId]);
        return { id: taskId, status: "CANCELLED" };
      },
    },
  });

  await service.getTask({ userId: "user-1", roles: ["task:manage"] }, "task-2");
  await service.cancelTask({ userId: "user-1", roles: ["task:manage"] }, "task-2");

  assert.deepEqual(calls, [
    ["rbac", "read", "task-2"],
    ["audit", "gateway.task.read.requested", "task-2"],
    ["scheduler:get", "task-2"],
    ["rbac", "cancel", "task-2"],
    ["audit", "gateway.task.cancel.requested", "task-2"],
    ["scheduler:cancel", "task-2"],
  ]);
});
