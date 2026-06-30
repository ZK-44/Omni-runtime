const test = require("node:test");
const assert = require("node:assert/strict");
const { request } = require("node:http");
const { createApp } = require("./app");
const { createInMemorySchedulerService, createInMemoryBullMq } = require("../../../packages/scheduler/src");
const { createInMemoryAuditService } = require("../../../packages/audit/src");

async function withServer(server, run) {
  await new Promise((resolve) => server.listen(0, resolve));
  try {
    const address = server.address();
    return await run(address.port);
  } finally {
    await new Promise((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
}

function sendRequest(port, { method, path, headers, body }) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        port,
        host: "127.0.0.1",
        method,
        path,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const raw = Buffer.concat(chunks).toString("utf8");
          resolve({
            statusCode: res.statusCode,
            body: raw ? JSON.parse(raw) : null,
          });
        });
      },
    );

    req.on("error", reject);

    if (body) {
      req.write(body);
    }

    req.end();
  });
}

test("HTTP flow supports create, get, and cancel task endpoints", async () => {
  const server = createApp({
    schedulerService: createInMemorySchedulerService({
      bullmq: createInMemoryBullMq({ autoProcess: false }),
    }),
  });

  await withServer(server, async (port) => {
    const headers = {
      "x-user-id": "user-1",
      "x-user-roles": "task:manage",
      "content-type": "application/json",
    };

    const created = await sendRequest(port, {
      method: "POST",
      path: "/api/tasks",
      headers,
      body: JSON.stringify({
        title: "demo",
        agentKind: "CODEX",
        prompt: "Summarize the repo",
        workspaceRoot: "D:\\muti_agentRunning",
        allowedTools: ["read_file"],
      }),
    });

    assert.equal(created.statusCode, 202);
    assert.equal(created.body.data.title, "demo");
    assert.equal(created.body.data.prompt, "Summarize the repo");
    assert.equal(created.body.data.workspaceRoot, "D:\\muti_agentRunning");
    assert.deepEqual(created.body.data.allowedTools, ["read_file"]);
    assert.ok(created.body.data.id);

    const taskId = created.body.data.id;

    const fetched = await sendRequest(port, {
      method: "GET",
      path: `/api/tasks/${taskId}`,
      headers: {
        "x-user-id": "user-1",
        "x-user-roles": "task:manage",
      },
    });

    assert.equal(fetched.statusCode, 200);
    assert.equal(fetched.body.data.id, taskId);

    const cancelled = await sendRequest(port, {
      method: "POST",
      path: `/api/tasks/${taskId}/cancel`,
      headers: {
        "x-user-id": "user-1",
        "x-user-roles": "task:manage",
      },
    });

    assert.equal(cancelled.statusCode, 202);
    assert.equal(cancelled.body.data.status, "CANCELLED");
  });
});

test("HTTP flow returns 403 when RBAC rejects", async () => {
  const server = createApp();

  await withServer(server, async (port) => {
    const response = await sendRequest(port, {
      method: "POST",
      path: "/api/tasks",
      headers: {
        "x-user-id": "user-2",
        "content-type": "application/json",
      },
      body: JSON.stringify({ title: "demo", agentKind: "CODEX" }),
    });

    assert.equal(response.statusCode, 403);
    assert.equal(response.body.error, "Forbidden");
  });
});

test("HTTP flow supports GET /api/audit with taskId, userId, action, and result filters", async () => {
  const auditService = createInMemoryAuditService();
  await auditService.record({
    actorUserId: "user-1",
    taskId: "task-1",
    eventType: "prompt.recorded",
    message: "Prompt captured.",
    metadata: {
      action: "prompt",
      result: "captured",
      prompt: "build feature",
    },
  });
  await auditService.record({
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
  const server = createApp({
    auditService,
    schedulerService: createInMemorySchedulerService({
      bullmq: createInMemoryBullMq({ autoProcess: false }),
      auditService,
    }),
  });

  await withServer(server, async (port) => {
    const response = await sendRequest(port, {
      method: "GET",
      path: "/api/audit?taskId=task-2&userId=user-2&action=command&result=succeeded",
      headers: {
        "x-user-id": "user-1",
        "x-user-roles": "task:manage",
      },
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.length, 1);
    assert.equal(response.body.data[0].taskId, "task-2");
    assert.equal(response.body.data[0].metadata.command, "npm test");
  });
});

test("HTTP flow supports POST /api/omni/run for lightweight orchestration", async () => {
  const auditService = createInMemoryAuditService();
  const server = createApp({
    auditService,
    schedulerService: createInMemorySchedulerService({
      bullmq: createInMemoryBullMq({ autoProcess: false }),
      auditService,
    }),
  });

  await withServer(server, async (port) => {
    const response = await sendRequest(port, {
      method: "POST",
      path: "/api/omni/run",
      headers: {
        "x-user-id": "user-1",
        "x-user-roles": "task:manage",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        userTask: "Codex left my page at 127.0.0.1 unreachable. Please inspect the local dashboard.",
        agentMode: "mock",
        simulation: {
          failures: {
            claude_code: 2,
          },
        },
      }),
    });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.data.finalStatus, "completed");
    assert.equal(response.body.data.agentMode, "mock");
    assert.equal(response.body.data.steps[0].status, "fallback_used");
    assert.equal(response.body.data.steps[0].actualAgent, "codex");
    assert.equal(response.body.data.steps[3].status, "success");
    assert.equal(response.body.data.auditLogs.length > 0, true);
  });
});
