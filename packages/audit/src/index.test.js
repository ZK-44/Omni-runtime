const test = require("node:test");
const assert = require("node:assert/strict");
const {
  createInMemoryAuditService,
  createPostgresAuditService,
  normalizeAuditEvent,
} = require("./index");

test("AuditService.record stores prompt/response/command/file events with JSON metadata", async () => {
  const service = createInMemoryAuditService();

  await service.record({
    actorUserId: "user-1",
    taskId: "task-1",
    eventType: "prompt.recorded",
    message: "Prompt captured.",
    metadata: {
      action: "prompt",
      result: "captured",
      prompt: "write code",
    },
  });
  await service.record({
    actorUserId: "user-1",
    taskId: "task-1",
    eventType: "response.recorded",
    message: "Response captured.",
    metadata: {
      action: "response",
      result: "captured",
      response: "done",
    },
  });
  await service.record({
    actorUserId: "user-2",
    taskId: "task-2",
    eventType: "command.executed",
    message: "Command executed.",
    metadata: {
      action: "command",
      result: "succeeded",
      command: "npm test",
    },
  });
  await service.record({
    actorUserId: "user-2",
    taskId: "task-2",
    eventType: "file.changed",
    message: "File updated.",
    metadata: {
      action: "file_change",
      result: "modified",
      path: "packages/audit/src/index.js",
    },
  });

  assert.equal(service.events.length, 4);
  assert.equal(service.events[0].metadata.prompt, "write code");
  assert.equal(service.events[1].metadata.response, "done");
  assert.equal(service.events[2].metadata.command, "npm test");
  assert.equal(service.events[3].metadata.path, "packages/audit/src/index.js");
});

test("AuditService.query supports taskId, userId, action, and result filters", async () => {
  const service = createInMemoryAuditService();
  await service.record({
    actorUserId: "user-1",
    taskId: "task-1",
    eventType: "command.executed",
    message: "ok",
    metadata: { action: "command", result: "succeeded" },
  });
  await service.record({
    actorUserId: "user-2",
    taskId: "task-1",
    eventType: "command.executed",
    message: "fail",
    metadata: { action: "command", result: "failed" },
  });

  assert.equal((await service.query({ taskId: "task-1" })).length, 2);
  assert.equal((await service.query({ userId: "user-1" })).length, 1);
  assert.equal((await service.query({ action: "command" })).length, 2);
  assert.equal((await service.query({ result: "succeeded" })).length, 1);
  assert.equal((await service.query({ taskId: "task-1", result: "failed" }))[0].actorUserId, "user-2");
});

test("PostgreSQL AuditService stores metadata as JSONB and builds filtered query", async () => {
  const calls = [];
  const service = createPostgresAuditService({
    repository: {
      async initialize(tableName) {
        calls.push(["initialize", tableName]);
      },
      async insert(tableName, event) {
        calls.push(["insert", tableName, event]);
        return { ...event, id: "audit-1" };
      },
      async query(tableName, filters) {
        calls.push(["query", tableName, filters]);
        return [{ id: "audit-1", metadata: { action: "command", result: "succeeded" } }];
      },
    },
  });

  await service.initialize();
  const inserted = await service.record({
    actorUserId: "user-1",
    taskId: "task-1",
    eventType: "command.executed",
    message: "Command executed.",
    metadata: {
      action: "command",
      result: "succeeded",
      command: "npm test",
    },
  });
  const queried = await service.query({
    taskId: "task-1",
    userId: "user-1",
    action: "command",
    result: "succeeded",
  });

  assert.equal(inserted.id, "audit-1");
  assert.deepEqual(calls[0], ["initialize", "audit_logs"]);
  assert.equal(calls[1][1], "audit_logs");
  assert.deepEqual(calls[1][2].metadata, {
    action: "command",
    result: "succeeded",
    command: "npm test",
  });
  assert.deepEqual(calls[2], [
    "query",
    "audit_logs",
    { taskId: "task-1", userId: "user-1", action: "command", result: "succeeded" },
  ]);
  assert.equal(queried.length, 1);
});

test("normalizeAuditEvent validates required fields", () => {
  assert.throws(() => normalizeAuditEvent(null), /must be an object/);
  assert.throws(() => normalizeAuditEvent({}), /eventType is required/);
  assert.throws(() => normalizeAuditEvent({ eventType: "x" }), /message is required/);
  assert.throws(
    () => normalizeAuditEvent({ eventType: "x", message: "y", metadata: "bad" }),
    /metadata must be a JSON object/,
  );
});
