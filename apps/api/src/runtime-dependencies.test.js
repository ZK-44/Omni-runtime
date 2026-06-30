const test = require("node:test");
const assert = require("node:assert/strict");
const {
  buildCodexCliEnv,
  createRedisConnectionOptions,
  createRuntimeAdapters,
  createRuntimeDependencies,
  resolveTaskPrompt,
} = require("./runtime-dependencies");
const { createInMemoryAuditService } = require("../../../packages/audit/src");
const { ADAPTER_KIND } = require("../../../packages/contracts/src");

test("createRedisConnectionOptions builds BullMQ connection options from env", () => {
  const connection = createRedisConnectionOptions({
    REDIS_HOST: "redis.internal",
    REDIS_PORT: "6380",
    REDIS_USERNAME: "default",
    REDIS_PASSWORD: "secret",
    REDIS_DB: "2",
  });

  assert.deepEqual(connection, {
    host: "redis.internal",
    port: 6380,
    username: "default",
    password: "secret",
    db: 2,
    maxRetriesPerRequest: null,
  });
});

test("createRuntimeDependencies wires PostgreSQL audit and Redis scheduler services", async () => {
  const calls = [];
  const pool = {
    async end() {
      calls.push(["pool.end"]);
    },
  };
  const auditService = {
    async initialize() {
      calls.push(["audit.initialize"]);
    },
    async record() {},
    async query() {
      return [];
    },
  };
  const rbacService = {
    async authorize() {},
  };
  const schedulerService = {
    async close() {
      calls.push(["scheduler.close"]);
    },
  };

  const dependencies = await createRuntimeDependencies({
    env: {
      PGHOST: "postgres.internal",
      PGPORT: "5433",
      PGDATABASE: "omni_test",
      PGUSER: "tester",
      PGPASSWORD: "secret",
      REDIS_HOST: "redis.internal",
      REDIS_PORT: "6381",
      BULLMQ_QUEUE_NAME: "omni-jobs",
    },
    pool,
    auditService,
    rbacService,
    schedulerService,
  });

  assert.equal(typeof dependencies.auditService.record, "function");
  assert.equal(typeof dependencies.rbacService.authorize, "function");
  assert.equal(typeof dependencies.schedulerService.close, "function");

  await dependencies.close();
  assert.deepEqual(calls, [["audit.initialize"], ["scheduler.close"]]);
});

test("createRuntimeDependencies supports explicit memory mode", async () => {
  const dependencies = await createRuntimeDependencies({
    env: {
      OMNI_RUNTIME_MODE: "memory",
    },
  });

  assert.equal(typeof dependencies.auditService.record, "function");
  assert.equal(typeof dependencies.rbacService.authorize, "function");
  assert.equal(typeof dependencies.schedulerService.createTask, "function");

  await dependencies.close();
});

test("resolveTaskPrompt prefers prompt then description then title", () => {
  assert.equal(resolveTaskPrompt({ prompt: "prompt", description: "desc", title: "title" }), "prompt");
  assert.equal(resolveTaskPrompt({ description: "desc", title: "title" }), "desc");
  assert.equal(resolveTaskPrompt({ title: "title" }), "title");
  assert.throws(() => resolveTaskPrompt({}), /requires prompt, description, or title/);
});

test("buildCodexCliEnv forwards proxy and Codex auth related environment", () => {
  const childEnv = buildCodexCliEnv({
    CODEX_HOME: "C:\\Users\\86191\\.codex",
    HTTPS_PROXY: "http://127.0.0.1:7890",
    HTTP_PROXY: "http://127.0.0.1:7890",
    NO_PROXY: "localhost,127.0.0.1",
    NODE_EXTRA_CA_CERTS: "C:\\certs\\corp.pem",
  });

  assert.equal(childEnv.CODEX_HOME, "C:\\Users\\86191\\.codex");
  assert.equal(childEnv.HTTPS_PROXY, "http://127.0.0.1:7890");
  assert.equal(childEnv.HTTP_PROXY, "http://127.0.0.1:7890");
  assert.equal(childEnv.NO_PROXY, "localhost,127.0.0.1");
  assert.equal(childEnv.NODE_EXTRA_CA_CERTS, "C:\\certs\\corp.pem");
});

test("createRuntimeAdapters configures Codex CLI when CODEX_EXECUTOR_MODE=cli", async () => {
  const auditService = createInMemoryAuditService();
  const seenRunnerOptions = [];
  const adapters = createRuntimeAdapters({
    env: {
      CODEX_EXECUTOR_MODE: "cli",
      OMNI_WORKSPACE_ROOT: "D:\\muti_agentRunning",
      CODEX_COMMAND: "codex",
      CODEX_HOME: "C:\\Users\\86191\\.codex",
      HTTPS_PROXY: "http://127.0.0.1:7890",
    },
    auditService,
    codexRunner: async (command, options) => {
      seenRunnerOptions.push(options);
      return {
      command: `${command.command} ${command.args.join(" ")}`.trim(),
      exitCode: 0,
      stdout: "ok",
      stderr: "",
      };
    },
  });

  const result = await adapters[ADAPTER_KIND.CODEX].run(
    {
      id: "task-codex-cli-1",
      title: "fallback title",
      prompt: "ship it",
      adapter: ADAPTER_KIND.CODEX,
    },
    {
      id: "execution-1",
      attempt: 1,
    },
  );

  assert.equal(adapters[ADAPTER_KIND.CODEX].executorMode, "custom");
  assert.equal(result.metadata.executor, "cli");
  assert.equal(result.output.mode, "cli");
  assert.equal(result.output.commands[0].command, "codex exec --skip-git-repo-check -C D:\\muti_agentRunning ship it");
  assert.equal(seenRunnerOptions[0].env.CODEX_HOME, "C:\\Users\\86191\\.codex");
  assert.equal(seenRunnerOptions[0].env.HTTPS_PROXY, "http://127.0.0.1:7890");
});
