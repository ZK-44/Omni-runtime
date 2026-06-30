async function recordOmniAuditEvent(auditService, sink, event) {
  const recorded = await auditService.record(event);
  sink.push(recorded);
  return recorded;
}

async function recordRunStarted(auditService, sink, context) {
  return recordOmniAuditEvent(auditService, sink, {
    actorUserId: context.userId,
    eventType: "omni_pm.run.started",
    message: "Omni PM run started.",
    metadata: {
      source: "omni_pm",
      action: "run",
      result: "started",
      userTask: context.userTask,
    },
  });
}

async function recordRunCompleted(auditService, sink, context) {
  return recordOmniAuditEvent(auditService, sink, {
    actorUserId: context.userId,
    eventType: "omni_pm.run.completed",
    message: "Omni PM run completed.",
    metadata: {
      source: "omni_pm",
      action: "run",
      result: context.finalStatus,
      summary: context.summary,
      failedSteps: context.failedSteps,
    },
  });
}

async function recordStepEvent(auditService, sink, context) {
  return recordOmniAuditEvent(auditService, sink, {
    actorUserId: context.userId,
    eventType: context.eventType,
    message: context.message,
    metadata: {
      source: "omni_pm",
      action: "step",
      result: context.status,
      stepName: context.stepName,
      agentName: context.agentName,
      goal: context.goal,
      input: context.input,
      output: context.output,
      retryCount: context.retryCount,
      fallbackFrom: context.fallbackFrom,
      errorMessage: context.errorMessage || null,
    },
  });
}

module.exports = {
  recordRunCompleted,
  recordRunStarted,
  recordStepEvent,
};
