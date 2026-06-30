function createInMemoryAuditService() {
  const events = [];

  return {
    events,
    async record(event) {
      const normalizedEvent = normalizeAuditEvent(event);
      events.push(normalizedEvent);
      return normalizedEvent;
    },
    async listByTaskId(taskId) {
      return events.filter((event) => event.taskId === taskId);
    },
    async query(filters = {}) {
      return events.filter((event) => matchesAuditFilters(event, filters));
    },
  };
}

function createPostgresAuditService(options = {}) {
  const tableName = options.tableName || "audit_logs";
  const repository = options.repository || createPgAuditRepository(options);

  return {
    repository,
    async initialize() {
      if (typeof repository.initialize === "function") {
        await repository.initialize(tableName);
      }
    },
    async record(event) {
      const normalizedEvent = normalizeAuditEvent(event);
      return repository.insert(tableName, normalizedEvent);
    },
    async listByTaskId(taskId) {
      return repository.query(tableName, { taskId });
    },
    async query(filters = {}) {
      return repository.query(tableName, filters);
    },
  };
}

function createPgAuditRepository(options = {}) {
  const pool = options.pool;
  if (!pool) {
    throw new Error("PostgreSQL pool is required.");
  }

  return {
    async initialize(tableName) {
      const sql = `
        CREATE TABLE IF NOT EXISTS ${escapeIdentifier(tableName)} (
          id TEXT PRIMARY KEY,
          level TEXT NOT NULL,
          event_type TEXT NOT NULL,
          message TEXT NOT NULL,
          metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
          actor_user_id TEXT NULL,
          task_id TEXT NULL,
          task_execution_id TEXT NULL,
          created_at TIMESTAMPTZ NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${escapeIdentifier(`${tableName}_event_type_created_at_idx`)}
          ON ${escapeIdentifier(tableName)} (event_type, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${escapeIdentifier(`${tableName}_task_id_created_at_idx`)}
          ON ${escapeIdentifier(tableName)} (task_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${escapeIdentifier(`${tableName}_task_execution_id_created_at_idx`)}
          ON ${escapeIdentifier(tableName)} (task_execution_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS ${escapeIdentifier(`${tableName}_actor_user_id_created_at_idx`)}
          ON ${escapeIdentifier(tableName)} (actor_user_id, created_at DESC);
      `;
      await pool.query(sql);
    },
    async insert(tableName, event) {
      const sql = `
        INSERT INTO ${escapeIdentifier(tableName)} (
          level,
          event_type,
          message,
          metadata,
          actor_user_id,
          task_id,
          task_execution_id,
          created_at
        )
        VALUES ($1, $2, $3, $4::jsonb, $5, $6, $7, $8)
        RETURNING
          id,
          level,
          event_type AS "eventType",
          message,
          metadata,
          actor_user_id AS "actorUserId",
          task_id AS "taskId",
          task_execution_id AS "taskExecutionId",
          created_at AS "createdAt"
      `;
      const values = [
        event.level,
        event.eventType,
        event.message,
        JSON.stringify(event.metadata),
        event.actorUserId,
        event.taskId,
        event.taskExecutionId,
        event.createdAt,
      ];
      const result = await pool.query(sql, values);
      return result.rows[0];
    },
    async query(tableName, filters = {}) {
      const where = [];
      const values = [];

      if (filters.taskId) {
        values.push(filters.taskId);
        where.push(`task_id = $${values.length}`);
      }

      if (filters.userId) {
        values.push(filters.userId);
        where.push(`actor_user_id = $${values.length}`);
      }

      if (filters.action) {
        values.push(filters.action);
        where.push(`metadata ->> 'action' = $${values.length}`);
      }

      if (filters.result) {
        values.push(filters.result);
        where.push(`metadata ->> 'result' = $${values.length}`);
      }

      if (filters.eventType) {
        values.push(filters.eventType);
        where.push(`event_type = $${values.length}`);
      }

      const sql = `
        SELECT
          id,
          level,
          event_type AS "eventType",
          message,
          metadata,
          actor_user_id AS "actorUserId",
          task_id AS "taskId",
          task_execution_id AS "taskExecutionId",
          created_at AS "createdAt"
        FROM ${escapeIdentifier(tableName)}
        ${where.length > 0 ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY created_at DESC
      `;
      const result = await pool.query(sql, values);
      return result.rows;
    },
  };
}

function normalizeAuditEvent(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new Error("Audit event must be an object.");
  }

  if (typeof event.eventType !== "string" || event.eventType.trim() === "") {
    throw new Error("Audit eventType is required.");
  }

  if (typeof event.message !== "string" || event.message.trim() === "") {
    throw new Error("Audit message is required.");
  }

  return {
    id: event.id || null,
    level: event.level || "INFO",
    eventType: event.eventType.trim(),
    message: event.message.trim(),
    metadata: normalizeMetadata(event.metadata),
    actorUserId: event.actorUserId || null,
    taskId: event.taskId || null,
    taskExecutionId: event.taskExecutionId || null,
    createdAt: event.createdAt || new Date().toISOString(),
  };
}

function normalizeMetadata(metadata) {
  if (metadata === undefined) {
    return {};
  }

  if (metadata === null || typeof metadata !== "object" || Array.isArray(metadata)) {
    throw new Error("Audit metadata must be a JSON object.");
  }

  return metadata;
}

function matchesAuditFilters(event, filters) {
  if (filters.taskId && event.taskId !== filters.taskId) {
    return false;
  }

  if (filters.userId && event.actorUserId !== filters.userId) {
    return false;
  }

  if (filters.action && event.metadata.action !== filters.action) {
    return false;
  }

  if (filters.result && event.metadata.result !== filters.result) {
    return false;
  }

  if (filters.eventType && event.eventType !== filters.eventType) {
    return false;
  }

  return true;
}

function escapeIdentifier(identifier) {
  return `"${String(identifier).replace(/"/g, "\"\"")}"`;
}

module.exports = {
  createInMemoryAuditService,
  createPgAuditRepository,
  createPostgresAuditService,
  matchesAuditFilters,
  normalizeAuditEvent,
};
