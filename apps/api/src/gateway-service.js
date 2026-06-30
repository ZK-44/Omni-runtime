const { validateCreateTaskInput } = require("../../../packages/contracts/src");

class GatewayService {
  constructor({ rbacService, auditService, schedulerService }) {
    this.rbacService = rbacService;
    this.auditService = auditService;
    this.schedulerService = schedulerService;
  }

  async createTask(context, payload) {
    const input = validateCreateTaskInput(payload);

    await this.rbacService.authorize({
      userId: context.userId,
      roles: context.roles,
      resource: "tasks",
      action: "create",
      taskId: null,
    });

    await this.auditService.record({
      actorUserId: context.userId,
      eventType: "gateway.task.create.requested",
      message: "Task creation requested.",
      metadata: {
        title: input.title,
        adapter: input.adapter,
      },
    });

    return this.schedulerService.createTask(input, context);
  }

  async getTask(context, taskId) {
    await this.rbacService.authorize({
      userId: context.userId,
      roles: context.roles,
      resource: "tasks",
      action: "read",
      taskId,
    });

    await this.auditService.record({
      actorUserId: context.userId,
      eventType: "gateway.task.read.requested",
      message: "Task read requested.",
      metadata: { taskId },
    });

    return this.schedulerService.getTask(taskId, context);
  }

  async cancelTask(context, taskId) {
    await this.rbacService.authorize({
      userId: context.userId,
      roles: context.roles,
      resource: "tasks",
      action: "cancel",
      taskId,
    });

    await this.auditService.record({
      actorUserId: context.userId,
      eventType: "gateway.task.cancel.requested",
      message: "Task cancellation requested.",
      metadata: { taskId },
    });

    return this.schedulerService.cancelTask(taskId, context);
  }
}

module.exports = {
  GatewayService,
};
