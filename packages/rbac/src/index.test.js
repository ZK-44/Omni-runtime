const test = require("node:test");
const assert = require("node:assert/strict");
const { createInMemoryRbacService, RbacError } = require("./index");
const { createInMemoryAuditService } = require("../../audit/src");

function createSeed() {
  return {
    users: [
      { id: "user-allow", roleIds: ["role-admin"] },
      { id: "user-codex", roleIds: ["role-codex-runner"] },
      { id: "user-none", roleIds: [] },
    ],
    roles: [
      { id: "role-admin", name: "admin" },
      { id: "role-codex-runner", name: "codex-runner" },
    ],
    permissions: [
      { id: "perm-task-create", name: "tasks:create" },
      { id: "perm-task-read", name: "tasks:read" },
      { id: "perm-adapter-codex-run", name: "adapter:codex:run" },
      { id: "perm-adapter-all-run", name: "adapter:*:run" },
    ],
    policies: [
      { id: "policy-1", roleId: "role-admin", permissionId: "perm-task-create" },
      { id: "policy-2", roleId: "role-admin", permissionId: "perm-task-read" },
      { id: "policy-3", roleId: "role-admin", permissionId: "perm-adapter-all-run" },
      { id: "policy-4", roleId: "role-codex-runner", permissionId: "perm-adapter-codex-run" },
    ],
  };
}

test("rbac can resolves permissions from User, Role, Permission, and Policy models", async () => {
  const service = createInMemoryRbacService({ seed: createSeed() });

  assert.equal(await service.can("user-allow", "create", "tasks"), true);
  assert.equal(await service.can("user-allow", "run", "adapter:claude"), true);
  assert.equal(await service.can("user-codex", "run", "adapter:codex"), true);
  assert.equal(await service.can("user-codex", "run", "adapter:claude"), false);
  assert.equal(await service.can("user-none", "read", "tasks"), false);
});

test("rbac authorize writes audit when denied", async () => {
  const auditService = createInMemoryAuditService();
  const service = createInMemoryRbacService({
    seed: createSeed(),
    auditService,
  });

  await assert.rejects(
    () =>
      service.authorize({
        userId: "user-none",
        action: "run",
        resource: "adapter:codex",
        taskId: "task-1",
        taskExecutionId: "execution-1",
      }),
    RbacError,
  );

  assert.equal(auditService.events.at(-1).eventType, "rbac.authorization.denied");
  assert.equal(auditService.events.at(-1).metadata.permission, "adapter:codex:run");
});

test("rbac authorize keeps compatibility with direct context roles", async () => {
  const service = createInMemoryRbacService({ seed: { users: [], roles: [], permissions: [], policies: [] } });

  await assert.doesNotReject(() =>
    service.authorize({
      userId: "header-user",
      roles: ["adapter:codex:run"],
      action: "run",
      resource: "adapter:codex",
    }),
  );

  await assert.doesNotReject(() =>
    service.authorize({
      userId: "header-user",
      roles: ["task:manage"],
      action: "create",
      resource: "tasks",
    }),
  );
});
