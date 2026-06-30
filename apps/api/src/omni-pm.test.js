const test = require("node:test");
const assert = require("node:assert/strict");
const { createOmniPmService } = require("./omni-pm");
const { createInMemoryAuditService } = require("../../../packages/audit/src");

test("OmniPMService runs core steps and skips environment check when no browser keyword is present", async () => {
  const auditService = createInMemoryAuditService();
  const service = createOmniPmService({ auditService });

  const report = await service.run({
    userTask: "Implement a login feature for the account service.",
  }, {
    userId: "user-1",
  });

  assert.equal(report.finalStatus, "completed");
  assert.equal(report.agentMode, "mock");
  assert.equal(report.steps.length, 4);
  assert.equal(report.steps[0].step, "plan");
  assert.equal(report.steps[0].actualAgent, "claude_code");
  assert.equal(report.steps[1].actualAgent, "codex");
  assert.equal(report.steps[2].actualAgent, "claude_code");
  assert.equal(report.steps[3].status, "skipped");
  assert.equal(report.auditLogs.some((event) => event.eventType === "omni_pm.run.completed"), true);
});

test("OmniPMService uses fallback agent and still completes with browser checks when required", async () => {
  const auditService = createInMemoryAuditService();
  const service = createOmniPmService({ auditService });

  const report = await service.run({
    userTask: "Codex left my page at 127.0.0.1 unreachable. Please inspect the local dashboard in the browser.",
    simulation: {
      failures: {
        claude_code: 2,
        openclaw: 2,
      },
    },
  }, {
    userId: "user-1",
  });

  assert.equal(report.finalStatus, "completed");
  assert.equal(report.steps[0].status, "fallback_used");
  assert.equal(report.steps[0].actualAgent, "codex");
  assert.equal(report.steps[3].status, "fallback_used");
  assert.equal(report.steps[3].actualAgent, "codex");
});

test("OmniPMService hybrid mode falls back to mock output when a real command is unavailable", async () => {
  const auditService = createInMemoryAuditService();
  const service = createOmniPmService({
    auditService,
    env: {
      CODEX_COMMAND: "codex",
      CLAUDE_CODE_COMMAND: "definitely-missing-claude-command",
      OPENCLAW_COMMAND: "definitely-missing-openclaw-command",
      OMNI_WORKSPACE_ROOT: "D:\\muti_agentRunning",
    },
  });

  const report = await service.run({
    userTask: "Review my local dashboard at 127.0.0.1 and explain the implementation plan.",
    agentMode: "hybrid",
  }, {
    userId: "user-1",
  });

  assert.equal(report.finalStatus, "completed");
  assert.equal(report.agentMode, "hybrid");
  assert.match(report.steps[0].result, /Mock fallback reason/);
  assert.equal(report.steps[3].status, "success");
});
