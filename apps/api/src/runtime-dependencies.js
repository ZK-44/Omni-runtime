const { Pool } = require("pg");
const { createInMemoryAuditService, createPostgresAuditService } = require("../../../packages/audit/src");
const { createCodexCliExecutor, createDefaultAdapters } = require("../../../packages/adapters/src");
const { createInMemoryRbacService } = require("../../../packages/rbac/src");
const { createBullMqSchedulerService, createInMemorySchedulerService } = require("../../../packages/scheduler/src");

async function createRuntimeDependencies(options = {}) {
  const env = options.env || process.env;
  if (String(env.OMNI_RUNTIME_MODE || "").toLowerCase() === "memory") {
    const auditService = options.auditService || createInMemoryAuditService();
    const rbacService = options.rbacService || createInMemoryRbacService({ auditService });
    const adapters = options.adapters || createRuntimeAdapters({ env, auditService });
    const schedulerService =
      options.schedulerService ||
      createInMemorySchedulerService({
        auditService,
        rbacService,
        adapters,
      });

    return {
      auditService,
      rbacService,
      schedulerService,
      async close() {
        if (schedulerService && typeof schedulerService.close === "function") {
          await schedulerService.close();
        }
      },
    };
  }

  const pool = options.pool || new Pool({
    connectionString: env.DATABASE_URL || undefined,
    host: env.PGHOST || "127.0.0.1",
    port: Number(env.PGPORT || 5432),
    database: env.PGDATABASE || "omni",
    user: env.PGUSER || "omni",
    password: env.PGPASSWORD || "omni",
  });
  const auditService = options.auditService || createPostgresAuditService({
    pool,
    tableName: env.AUDIT_TABLE_NAME || "audit_logs",
  });
  if (typeof auditService.initialize === "function") {
    await auditService.initialize();
  }

  const redisConnection = options.redisConnection || createRedisConnectionOptions(env);
  const rbacService = options.rbacService || createInMemoryRbacService({ auditService });
  const adapters = options.adapters || createRuntimeAdapters({ env, auditService });
  const schedulerService = options.schedulerService || createBullMqSchedulerService({
    auditService,
    rbacService,
    adapters,
    connection: redisConnection,
    queueName: env.BULLMQ_QUEUE_NAME || "omni-tasks",
  });

  return {
    auditService,
    rbacService,
    schedulerService,
    async close() {
      if (schedulerService && typeof schedulerService.close === "function") {
        await schedulerService.close();
      }

      if (!options.pool && pool && typeof pool.end === "function") {
        await pool.end();
      }
    },
  };
}

function createRuntimeAdapters({ env = process.env, auditService, codexRunner, codexCommandFactory } = {}) {
  const executors = {};
  const workspaceRoot = env.OMNI_WORKSPACE_ROOT || "D:\\muti_agentRunning";

  if (String(env.CODEX_EXECUTOR_MODE || "").toLowerCase() === "cli") {
    executors.CODEX = createCodexCliExecutor({
      auditService,
      env: buildCodexCliEnv(env),
      workspaceRoot,
      runner: codexRunner,
      commandFactory:
        codexCommandFactory ||
        ((task) => [
          {
            command: env.CODEX_COMMAND || "codex",
            args: [
              "exec",
              "--skip-git-repo-check",
              "-C",
              workspaceRoot,
              resolveTaskPrompt(task),
            ],
          },
        ]),
    });
  }

  return createDefaultAdapters({
    auditService,
    executors,
  });
}

function buildCodexCliEnv(env = process.env) {
  const childEnv = { ...process.env };
  const passthroughKeys = [
    "CODEX_HOME",
    "OPENAI_API_KEY",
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

function createRedisConnectionOptions(env = process.env) {
  return {
    host: env.REDIS_HOST || "127.0.0.1",
    port: Number(env.REDIS_PORT || 6379),
    username: env.REDIS_USERNAME || undefined,
    password: env.REDIS_PASSWORD || undefined,
    db: Number(env.REDIS_DB || 0),
    maxRetriesPerRequest: null,
  };
}

function resolveTaskPrompt(task = {}) {
  const prompt = [task.prompt, task.description, task.title].find(
    (value) => typeof value === "string" && value.trim() !== "",
  );

  if (!prompt) {
    throw new Error("Codex CLI task requires prompt, description, or title.");
  }

  return prompt.trim();
}

module.exports = {
  buildCodexCliEnv,
  createRuntimeAdapters,
  createRedisConnectionOptions,
  createRuntimeDependencies,
  resolveTaskPrompt,
};
