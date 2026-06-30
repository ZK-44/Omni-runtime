const { createServer } = require("node:http");
const { GatewayService } = require("./gateway-service");
const { createOmniPmService } = require("./omni-pm");
const { createInMemoryRbacService, RbacError } = require("../../../packages/rbac/src");
const { createInMemoryAuditService } = require("../../../packages/audit/src");
const { createInMemorySchedulerService, TaskNotFoundError } = require("../../../packages/scheduler/src");

function createApp(dependencies = {}) {
  const auditService = dependencies.auditService || createInMemoryAuditService();
  const rbacService = dependencies.rbacService || createInMemoryRbacService({ auditService });
  const schedulerService = dependencies.schedulerService || createInMemorySchedulerService({ auditService, rbacService });
  const gatewayService =
    dependencies.gatewayService ||
    new GatewayService({
      rbacService,
      auditService,
      schedulerService,
    });
  const omniPmService = dependencies.omniPmService || createOmniPmService({ auditService });

  return createServer(async (req, res) => {
    try {
      const context = buildRequestContext(req);
      const route = matchRoute(req.method, req.url || "/");

      if (!route) {
        sendJson(res, 404, { error: "Not Found" });
        return;
      }

      if (route.name === "createTask") {
        const payload = await readJsonBody(req);
        const task = await gatewayService.createTask(context, payload);
        sendJson(res, 202, { data: task });
        return;
      }

      if (route.name === "getTask") {
        const task = await gatewayService.getTask(context, route.params.id);
        sendJson(res, 200, { data: task });
        return;
      }

      if (route.name === "cancelTask") {
        const task = await gatewayService.cancelTask(context, route.params.id);
        sendJson(res, 202, { data: task });
        return;
      }

      if (route.name === "listAudit") {
        const events = await auditService.query({
          taskId: route.params.taskId,
          userId: route.params.userId,
          action: route.params.action,
          result: route.params.result,
        });
        sendJson(res, 200, { data: events });
        return;
      }

      if (route.name === "runOmniPm") {
        const payload = await readJsonBody(req);
        const report = await omniPmService.run(payload, context);
        sendJson(res, 200, { data: report });
        return;
      }
    } catch (error) {
      handleError(res, error);
    }
  });
}

function buildRequestContext(req) {
  const userId = req.headers["x-user-id"];
  if (typeof userId !== "string" || userId.trim() === "") {
    const error = new Error("x-user-id header is required.");
    error.statusCode = 400;
    throw error;
  }

  const rawRoles = req.headers["x-user-roles"];
  const roles =
    typeof rawRoles === "string" && rawRoles.trim() !== ""
      ? rawRoles.split(",").map((role) => role.trim()).filter(Boolean)
      : [];

  return {
    userId,
    roles,
  };
}

function matchRoute(method, url) {
  const pathname = new URL(url, "http://localhost").pathname;

  if (method === "POST" && pathname === "/api/tasks") {
    return { name: "createTask", params: {} };
  }

  const taskMatch = pathname.match(/^\/api\/tasks\/([^/]+)$/);
  if (method === "GET" && taskMatch) {
    return { name: "getTask", params: { id: taskMatch[1] } };
  }

  const cancelMatch = pathname.match(/^\/api\/tasks\/([^/]+)\/cancel$/);
  if (method === "POST" && cancelMatch) {
    return { name: "cancelTask", params: { id: cancelMatch[1] } };
  }

  if (method === "GET" && pathname === "/api/audit") {
    const urlObject = new URL(url, "http://localhost");
    return {
      name: "listAudit",
      params: {
        taskId: urlObject.searchParams.get("taskId"),
        userId: urlObject.searchParams.get("userId"),
        action: urlObject.searchParams.get("action"),
        result: urlObject.searchParams.get("result"),
      },
    };
  }

  if (method === "POST" && pathname === "/api/omni/run") {
    return { name: "runOmniPm", params: {} };
  }

  return null;
}

async function readJsonBody(req) {
  const chunks = [];

  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString("utf8");

  try {
    return JSON.parse(raw);
  } catch {
    const error = new Error("Request body must be valid JSON.");
    error.statusCode = 400;
    throw error;
  }
}

function handleError(res, error) {
  if (error instanceof RbacError) {
    sendJson(res, 403, { error: error.message });
    return;
  }

  if (error instanceof TaskNotFoundError) {
    sendJson(res, 404, { error: error.message });
    return;
  }

  if (typeof error.statusCode === "number") {
    sendJson(res, error.statusCode, { error: error.message });
    return;
  }

  sendJson(res, 500, { error: "Internal Server Error" });
}

function sendJson(res, statusCode, payload) {
  res.statusCode = statusCode;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.end(JSON.stringify(payload));
}

module.exports = {
  createApp,
  buildRequestContext,
  matchRoute,
};
