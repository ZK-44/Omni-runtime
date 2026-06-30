const { randomUUID } = require("node:crypto");
const { TASK_STATUS } = require("../../contracts/src");
const { createInMemoryAuditService } = require("../../audit/src");
const { createDefaultAdapters, getAdapter, AdapterTimeoutError } = require("../../adapters/src");
const { createInMemoryRbacService } = require("../../rbac/src");

class TaskNotFoundError extends Error {
  constructor(taskId) {
    super(`Task ${taskId} not found.`);
    this.name = "TaskNotFoundError";
    this.statusCode = 404;
  }
}

function loadBullMq() {
  return require("bullmq");
}

function createInMemorySchedulerService(options = {}) {
  return createBullMqSchedulerService({
    ...options,
    bullmq: options.bullmq || createInMemoryBullMq(),
  });
}

function createBullMqSchedulerService(options = {}) {
  const bullmq = options.bullmq || loadBullMq();
  const QueueClass = bullmq.Queue;
  const WorkerClass = bullmq.Worker;
  const auditService = options.auditService || createInMemoryAuditService();
  const rbacService = options.rbacService || createInMemoryRbacService({ auditService });
  const adapters = options.adapters || createDefaultAdapters({ auditService });
  const now = options.now || (() => new Date());
  const queueName = options.queueName || "omni-tasks";
  const defaultMaxAttempts = options.defaultMaxAttempts || 3;
  const tasks = new Map();
  const taskExecutions = new Map();
  const queue = new QueueClass(queueName, {
    connection: options.connection,
    defaultJobOptions: options.defaultJobOptions,
  });

  const worker = new WorkerClass(
    queueName,
    async (job) =>
      processJob(job, { tasks, taskExecutions, auditService, rbacService, adapters, now, defaultMaxAttempts }),
    {
      connection: options.connection,
      concurrency: options.concurrency || 1,
      ...options.workerOptions,
    },
  );

  return {
    tasks,
    taskExecutions,
    queue,
    worker,
    auditService,
    rbacService,
    async createTask(input, context = {}) {
      const timestamp = now().toISOString();
      const task = {
        id: randomUUID(),
        title: input.title,
        description: input.description || null,
        prompt: input.prompt || null,
        adapter: input.adapter || input.agentKind,
        agentKind: input.adapter || input.agentKind,
        priority: input.priority ?? 100,
        maxAttempts: input.maxAttempts ?? defaultMaxAttempts,
        timeoutMs: input.timeoutMs ?? null,
        workspaceRoot: input.workspaceRoot || null,
        allowedTools: Array.isArray(input.allowedTools) ? [...input.allowedTools] : [],
        requestedById: context.userId || null,
        status: TASK_STATUS.PENDING,
        createdAt: timestamp,
        updatedAt: timestamp,
        startedAt: null,
        finishedAt: null,
        cancelRequestedAt: null,
        lastErrorMessage: null,
        lastResult: null,
      };

      tasks.set(task.id, task);
      taskExecutions.set(task.id, []);

      await recordTaskStatusChange({
        auditService,
        task,
        toStatus: TASK_STATUS.PENDING,
        actorUserId: context.userId || null,
        metadata: { reason: "task_created" },
      });

      await queue.add(
        "execute-task",
        { taskId: task.id },
        {
          jobId: task.id,
          attempts: task.maxAttempts,
          priority: task.priority,
        },
      );

      await auditService.record({
        actorUserId: context.userId || null,
        taskId: task.id,
        eventType: "scheduler.task.enqueued",
        message: "Task was added to BullMQ queue.",
        metadata: {
          adapter: task.adapter,
          priority: task.priority,
          maxAttempts: task.maxAttempts,
        },
      });

      return cloneTask(task, taskExecutions.get(task.id));
    },
    async getTask(taskId) {
      const task = tasks.get(taskId);
      if (!task) {
        throw new TaskNotFoundError(taskId);
      }

      return cloneTask(task, taskExecutions.get(taskId));
    },
    async cancelTask(taskId, context = {}) {
      const task = tasks.get(taskId);
      if (!task) {
        throw new TaskNotFoundError(taskId);
      }

      if (isTerminalStatus(task.status)) {
        return cloneTask(task, taskExecutions.get(taskId));
      }

      task.cancelRequestedAt = now().toISOString();
      await transitionTask(task, taskExecutions.get(taskId), auditService, {
        toStatus: TASK_STATUS.CANCELLED,
        actorUserId: context.userId || null,
        metadata: { reason: "cancel_requested" },
        now,
      });

      if (typeof queue.getJob === "function") {
        const job = await queue.getJob(taskId);
        if (job && typeof job.remove === "function") {
          await job.remove();
        }
      }

      return cloneTask(task, taskExecutions.get(taskId));
    },
    async close() {
      if (worker && typeof worker.close === "function") {
        await worker.close();
      }

      if (queue && typeof queue.close === "function") {
        await queue.close();
      }
    },
  };
}

async function processJob(job, context) {
  const { tasks, taskExecutions, auditService, rbacService, adapters, now } = context;
  const task = tasks.get(job.data.taskId);

  if (!task) {
    throw new TaskNotFoundError(job.data.taskId);
  }

  if (task.status === TASK_STATUS.CANCELLED) {
    return { cancelled: true };
  }

  const executions = taskExecutions.get(task.id);
  const attempt = (job.attemptsMade || 0) + 1;
  const execution = {
    id: randomUUID(),
    taskId: task.id,
    attempt,
    status: TASK_STATUS.PENDING,
    adapterRunId: null,
    outputPayload: null,
    errorMessage: null,
    createdAt: now().toISOString(),
    updatedAt: now().toISOString(),
    startedAt: now().toISOString(),
    finishedAt: null,
  };
  const executionTracker = createExecutionTracker();

  executions.push(execution);
  await transitionTask(task, executions, auditService, {
    toStatus: TASK_STATUS.RUNNING,
    metadata: { attempt },
    now,
  });
  await transitionExecution(execution, auditService, {
    toStatus: TASK_STATUS.RUNNING,
    metadata: { attempt },
    now,
  });

  try {
    await rbacService.authorize({
      userId: task.requestedById,
      action: "run",
      resource: `adapter:${String(task.adapter).toLowerCase()}`,
      taskId: task.id,
      taskExecutionId: execution.id,
    });

    const adapter = getAdapter(adapters, task.adapter);
    const result = await executeWithOptionalTimeout(
      adapter.run(task, execution, { actorUserId: task.requestedById, executionTracker }),
      task.timeoutMs,
      `Task ${task.id} exceeded timeout of ${task.timeoutMs}ms.`,
    );

    if (task.status === TASK_STATUS.CANCELLED) {
      execution.finishedAt = now().toISOString();
      execution.updatedAt = execution.finishedAt;
      return { cancelled: true };
    }

    execution.adapterRunId = result && result.adapterRunId ? result.adapterRunId : null;
    execution.outputPayload = result && Object.prototype.hasOwnProperty.call(result, "output") ? result.output : result;
    execution.finishedAt = now().toISOString();
    execution.updatedAt = execution.finishedAt;
    task.lastResult = execution.outputPayload;
    task.lastErrorMessage = null;

    await transitionExecution(execution, auditService, {
      toStatus: TASK_STATUS.SUCCEEDED,
      metadata: { attempt },
      now,
    });
    await transitionTask(task, executions, auditService, {
      toStatus: TASK_STATUS.SUCCEEDED,
      metadata: { attempt },
      now,
    });

    return result;
  } catch (error) {
    const normalizedError = normalizeExecutionError(error);
    const lastOutput = executionTracker.snapshot ? buildTrackedOutputSnapshot(executionTracker.snapshot, normalizedError) : null;
    execution.errorMessage = normalizedError.message;
    execution.outputPayload = lastOutput;
    execution.finishedAt = now().toISOString();
    execution.updatedAt = execution.finishedAt;
    task.lastErrorMessage = normalizedError.message;
    if (lastOutput) {
      task.lastResult = lastOutput;
    }

    const finalAttempt = attempt >= (job.opts.attempts || 1);
    const failedStatus = normalizedError instanceof AdapterTimeoutError ? TASK_STATUS.TIMEOUT : TASK_STATUS.FAILED;

    await transitionExecution(execution, auditService, {
      toStatus: failedStatus,
      metadata: {
        attempt,
        finalAttempt,
        ...(lastOutput ? { lastOutput } : {}),
      },
      now,
    });

    if (finalAttempt) {
      await transitionTask(task, executions, auditService, {
        toStatus: failedStatus,
        metadata: {
          attempt,
          finalAttempt,
          ...(lastOutput ? { lastOutput } : {}),
        },
        now,
      });
    } else {
      await auditService.record({
        taskId: task.id,
        taskExecutionId: execution.id,
        eventType: "scheduler.task.retry.scheduled",
        message: "Task execution failed and will be retried.",
        metadata: {
          attempt,
          nextAttempt: attempt + 1,
          errorMessage: normalizedError.message,
          ...(lastOutput ? { lastOutput } : {}),
        },
      });
    }

    throw normalizedError;
  }
}

async function transitionTask(task, executions, auditService, options) {
  const previousStatus = task.status;
  const nextStatus = options.toStatus;

  task.status = nextStatus;
  task.updatedAt = options.now().toISOString();

  if (nextStatus === TASK_STATUS.RUNNING && !task.startedAt) {
    task.startedAt = task.updatedAt;
  }

  if (isTerminalStatus(nextStatus)) {
    task.finishedAt = task.updatedAt;
  }

  await recordTaskStatusChange({
    auditService,
    task,
    fromStatus: previousStatus,
    toStatus: nextStatus,
    actorUserId: options.actorUserId || null,
    metadata: {
      executionCount: executions.length,
      ...options.metadata,
    },
  });
}

async function transitionExecution(execution, auditService, options) {
  const previousStatus = execution.status;
  execution.status = options.toStatus;
  execution.updatedAt = options.now().toISOString();

  await auditService.record({
    taskId: execution.taskId,
    taskExecutionId: execution.id,
    eventType: "scheduler.task_execution.status.changed",
    message: `Task execution status changed from ${previousStatus} to ${execution.status}.`,
    metadata: {
      attempt: execution.attempt,
      fromStatus: previousStatus,
      toStatus: execution.status,
      ...options.metadata,
    },
  });
}

async function recordTaskStatusChange({ auditService, task, fromStatus = null, toStatus, actorUserId, metadata }) {
  await auditService.record({
    actorUserId,
    taskId: task.id,
    eventType: "scheduler.task.status.changed",
    message: `Task status changed${fromStatus ? ` from ${fromStatus}` : ""} to ${toStatus}.`,
    metadata: {
      fromStatus,
      toStatus,
      ...metadata,
    },
  });
}

function isTerminalStatus(status) {
  return (
    status === TASK_STATUS.SUCCEEDED ||
    status === TASK_STATUS.FAILED ||
    status === TASK_STATUS.CANCELLED ||
    status === TASK_STATUS.TIMEOUT
  );
}

function normalizeExecutionError(error) {
  if (error instanceof AdapterTimeoutError) {
    return error;
  }

  if (error && error.name === "AbortError") {
    return new AdapterTimeoutError(error.message, { cause: error });
  }

  return error instanceof Error ? error : new Error(String(error));
}

async function executeWithOptionalTimeout(promise, timeoutMs, message) {
  if (!timeoutMs) {
    return promise;
  }

  let timeoutHandle;
  const timeoutPromise = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      reject(new AdapterTimeoutError(message));
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timeoutHandle);
  }
}

function cloneTask(task, executions = []) {
  return {
    ...task,
    executions: executions.map((execution) => ({ ...execution })),
  };
}

function createExecutionTracker() {
  return {
    snapshot: null,
    update(snapshot) {
      this.snapshot = { ...snapshot };
    },
  };
}

function buildTrackedOutputSnapshot(snapshot, error) {
  return {
    ...snapshot,
    timedOut: error instanceof AdapterTimeoutError,
    errorMessage: error instanceof Error ? error.message : String(error),
  };
}

function createInMemoryBullMq(options = {}) {
  const state = {
    stores: new Map(),
    queues: new Map(),
  };
  const autoProcess = options.autoProcess !== false;

  class InMemoryQueue {
    constructor(name) {
      this.name = name;
      let store = state.stores.get(name);
      if (!store) {
        store = { jobs: new Map(), worker: null };
        state.stores.set(name, store);
      }

      this.store = store;
      this.jobs = store.jobs;
      state.queues.set(name, this);
    }

    async add(name, data, opts = {}) {
      const job = new InMemoryJob(this, {
        id: opts.jobId || randomUUID(),
        name,
        data,
        opts,
      });
      this.jobs.set(job.id, job);
      if (autoProcess) {
        queueMicrotask(() => {
          if (this.store.worker) {
            this.store.worker.runJob(job).catch(() => {});
          }
        });
      }
      return job;
    }

    async getJob(id) {
      return this.jobs.get(id) || null;
    }

    async close() {}
  }

  class InMemoryWorker {
    constructor(name, processor) {
      this.name = name;
      this.processor = processor;
      this.queue = state.queues.get(name) || new InMemoryQueue(name);
      this.jobs = this.queue.jobs;
      this.queue.store.worker = this;
    }

    async runJob(job) {
      if (job.removed) {
        return;
      }

      const maxAttempts = job.opts.attempts || 1;
      while (job.attemptsMade < maxAttempts && !job.removed) {
        try {
          await this.processor(job);
          this.jobs.delete(job.id);
          return;
        } catch (error) {
          job.attemptsMade += 1;
          if (job.attemptsMade >= maxAttempts) {
            return;
          }
        }
      }
    }

    async close() {}
  }

  class InMemoryJob {
    constructor(queue, { id, name, data, opts }) {
      this.queue = queue;
      this.id = id;
      this.name = name;
      this.data = data;
      this.opts = opts;
      this.attemptsMade = 0;
      this.removed = false;
    }

    async remove() {
      this.removed = true;
      this.queue.jobs.delete(this.id);
    }
  }

  return {
    Queue: InMemoryQueue,
    Worker: InMemoryWorker,
  };
}

module.exports = {
  TaskNotFoundError,
  buildTrackedOutputSnapshot,
  createBullMqSchedulerService,
  createExecutionTracker,
  createInMemorySchedulerService,
  createInMemoryBullMq,
};
