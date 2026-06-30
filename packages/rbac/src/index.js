const { createInMemoryAuditService } = require("../../audit/src");

class RbacError extends Error {
  constructor(message = "Forbidden", options = {}) {
    super(message);
    this.name = "RbacError";
    this.statusCode = 403;
    this.permission = options.permission || null;
  }
}

function createInMemoryRbacService(options = {}) {
  const auditService = options.auditService || createInMemoryAuditService();
  const store = createRbacStore(options.seed || createDefaultSeed());

  return {
    store,
    auditService,
    async can(userId, action, resource, context = {}) {
      const permission = buildPermissionString(resource, action);
      const user = store.users.get(userId) || null;
      const roleNames = resolveRoleNames(store, userId, context.roles);
      const permissions = resolvePermissionsForRoles(store, roleNames);

      if (permissions.has(permission)) {
        return true;
      }

      if (matchesWildcardPermission(permissions, permission)) {
        return true;
      }

      if (context.roles && context.roles.includes("task:manage") && resource === "tasks") {
        return true;
      }

      if (context.roles && context.roles.includes(permission)) {
        return true;
      }

      if (user && Array.isArray(user.permissions) && user.permissions.includes(permission)) {
        return true;
      }

      return false;
    },
    async authorize(context) {
      const allowed = await this.can(context.userId, context.action, context.resource, context);
      if (allowed) {
        return;
      }

      const permission = buildPermissionString(context.resource, context.action);
      await auditService.record({
        actorUserId: context.userId || null,
        taskId: context.taskId || null,
        taskExecutionId: context.taskExecutionId || null,
        eventType: "rbac.authorization.denied",
        message: `Access denied for permission ${permission}.`,
        metadata: {
          action: context.action,
          resource: context.resource,
          permission,
          roles: context.roles || [],
        },
      });
      throw new RbacError("Forbidden", { permission });
    },
  };
}

function createRbacStore(seed) {
  return {
    users: new Map((seed.users || []).map((user) => [user.id, normalizeUser(user)])),
    roles: new Map((seed.roles || []).map((role) => [role.id, normalizeRole(role)])),
    permissions: new Map((seed.permissions || []).map((permission) => [permission.id, normalizePermission(permission)])),
    policies: new Map((seed.policies || []).map((policy) => [policy.id, normalizePolicy(policy)])),
  };
}

function buildPermissionString(resource, action) {
  return `${resource}:${action}`;
}

function resolveRoleNames(store, userId, contextRoles = []) {
  const roleNames = new Set(Array.isArray(contextRoles) ? contextRoles : []);
  const user = store.users.get(userId);
  if (user && Array.isArray(user.roleIds)) {
    for (const roleId of user.roleIds) {
      const role = store.roles.get(roleId);
      if (role) {
        roleNames.add(role.name);
      }
    }
  }

  return roleNames;
}

function resolvePermissionsForRoles(store, roleNames) {
  const permissions = new Set();
  const rolesByName = new Map(Array.from(store.roles.values()).map((role) => [role.name, role]));

  for (const roleName of roleNames) {
    const role = rolesByName.get(roleName);
    if (!role) {
      continue;
    }

    for (const policy of store.policies.values()) {
      if (policy.roleId !== role.id || policy.effect !== "ALLOW") {
        continue;
      }

      const permission = store.permissions.get(policy.permissionId);
      if (permission) {
        permissions.add(permission.name);
      }
    }
  }

  return permissions;
}

function matchesWildcardPermission(permissions, targetPermission) {
  const targetParts = String(targetPermission).split(":");

  for (const permission of permissions) {
    const permissionParts = String(permission).split(":");
    if (permissionParts.length !== targetParts.length) {
      continue;
    }

    let matched = true;
    for (let index = 0; index < permissionParts.length; index += 1) {
      if (permissionParts[index] !== "*" && permissionParts[index] !== targetParts[index]) {
        matched = false;
        break;
      }
    }

    if (matched) {
      return true;
    }
  }

  return false;
}

function normalizeUser(user) {
  return {
    id: user.id,
    name: user.name || null,
    roleIds: Array.isArray(user.roleIds) ? user.roleIds : [],
    permissions: Array.isArray(user.permissions) ? user.permissions : [],
  };
}

function normalizeRole(role) {
  return {
    id: role.id,
    name: role.name,
    description: role.description || null,
  };
}

function normalizePermission(permission) {
  return {
    id: permission.id,
    name: permission.name,
    description: permission.description || null,
  };
}

function normalizePolicy(policy) {
  return {
    id: policy.id,
    roleId: policy.roleId,
    permissionId: policy.permissionId,
    effect: policy.effect || "ALLOW",
  };
}

function createDefaultSeed() {
  return {
    users: [
      {
        id: "user-1",
        roleIds: ["role-task-manager"],
      },
    ],
    roles: [
      {
        id: "role-task-manager",
        name: "task:manage",
      },
    ],
    permissions: [
      { id: "perm-tasks-create", name: "tasks:create" },
      { id: "perm-tasks-read", name: "tasks:read" },
      { id: "perm-tasks-cancel", name: "tasks:cancel" },
      { id: "perm-adapter-openclaw-run", name: "adapter:openclaw:run" },
      { id: "perm-adapter-codex-run", name: "adapter:codex:run" },
      { id: "perm-adapter-claude-run", name: "adapter:claude:run" },
    ],
    policies: [
      { id: "policy-1", roleId: "role-task-manager", permissionId: "perm-tasks-create" },
      { id: "policy-2", roleId: "role-task-manager", permissionId: "perm-tasks-read" },
      { id: "policy-3", roleId: "role-task-manager", permissionId: "perm-tasks-cancel" },
      { id: "policy-4", roleId: "role-task-manager", permissionId: "perm-adapter-openclaw-run" },
      { id: "policy-5", roleId: "role-task-manager", permissionId: "perm-adapter-codex-run" },
      { id: "policy-6", roleId: "role-task-manager", permissionId: "perm-adapter-claude-run" },
    ],
  };
}

module.exports = {
  RbacError,
  buildPermissionString,
  createDefaultSeed,
  createInMemoryRbacService,
  createRbacStore,
};
