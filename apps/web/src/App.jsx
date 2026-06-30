import { useEffect, useState } from "react";

const adapterOptions = ["CODEX", "OPENCLAW", "CLAUDE"];
const omniModeOptions = [
  { value: "hybrid", label: "Hybrid" },
  { value: "real", label: "Real only" },
  { value: "mock", label: "Mock only" },
];

const defaultHeaders = {
  "x-user-id": "user-1",
  "x-user-roles": "task:manage",
};

const initialTaskForm = {
  title: "Verify Codex workflow",
  description: "Smoke test from the web console",
  adapter: "CODEX",
  priority: 100,
  maxAttempts: 2,
  timeoutMs: 120000,
};

const initialOmniForm = {
  userTask: "Inspect my dashboard workflow and coordinate Claude Code, Codex, and OpenClaw as needed.",
  agentMode: "hybrid",
  failClaude: false,
  failCodex: false,
  failOpenClaw: false,
};

const initialAuditFilters = {
  taskId: "",
  userId: "",
  action: "",
  result: "",
};

function App() {
  const [taskForm, setTaskForm] = useState(initialTaskForm);
  const [taskId, setTaskId] = useState("");
  const [task, setTask] = useState(null);
  const [omniForm, setOmniForm] = useState(initialOmniForm);
  const [omniReport, setOmniReport] = useState(null);
  const [auditFilters, setAuditFilters] = useState(initialAuditFilters);
  const [auditEvents, setAuditEvents] = useState([]);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState({
    create: false,
    fetch: false,
    cancel: false,
    audit: false,
    omni: false,
  });
  const latestExecution = task?.executions?.length ? task.executions[task.executions.length - 1] : null;

  useEffect(() => {
    fetchAudit();
  }, []);

  async function request(path, options = {}) {
    const response = await fetch(path, {
      ...options,
      headers: {
        ...defaultHeaders,
        ...(options.body ? { "content-type": "application/json" } : {}),
        ...(options.headers || {}),
      },
    });
    const payload = await response.json();
    if (!response.ok) {
      throw new Error(payload.error || "Request failed.");
    }
    return payload.data;
  }

  function logActivity(label, details) {
    setActivity((current) => [
      {
        id: `${Date.now()}-${Math.random()}`,
        label,
        details,
        createdAt: new Date().toLocaleTimeString(),
      },
      ...current,
    ].slice(0, 10));
  }

  async function createTask(event) {
    event.preventDefault();
    setLoading((current) => ({ ...current, create: true }));

    try {
      const created = await request("/api/tasks", {
        method: "POST",
        body: JSON.stringify({
          title: taskForm.title,
          description: taskForm.description,
          adapter: taskForm.adapter,
          priority: Number(taskForm.priority),
          maxAttempts: Number(taskForm.maxAttempts),
          timeoutMs: Number(taskForm.timeoutMs),
        }),
      });
      setTask(created);
      setTaskId(created.id);
      setAuditFilters((current) => ({ ...current, taskId: created.id }));
      logActivity("Task created", `${created.id} -> ${created.adapter}`);
      await fetchAudit({ ...auditFilters, taskId: created.id });
    } catch (error) {
      logActivity("Task create failed", error.message);
    } finally {
      setLoading((current) => ({ ...current, create: false }));
    }
  }

  async function runCollaborativeTask(event) {
    event.preventDefault();
    setLoading((current) => ({ ...current, omni: true }));

    try {
      const report = await request("/api/omni/run", {
        method: "POST",
        body: JSON.stringify({
          userTask: omniForm.userTask,
          agentMode: omniForm.agentMode,
          simulation: {
            failures: {
              ...(omniForm.failClaude ? { claude_code: 1 } : {}),
              ...(omniForm.failCodex ? { codex: 1 } : {}),
              ...(omniForm.failOpenClaw ? { openclaw: 1 } : {}),
            },
          },
        }),
      });
      setOmniReport(report);
      logActivity("Collaborative run", `${report.finalStatus} in ${report.agentMode} mode`);
      await fetchAudit();
    } catch (error) {
      logActivity("Collaborative run failed", error.message);
    } finally {
      setLoading((current) => ({ ...current, omni: false }));
    }
  }

  async function fetchTask() {
    if (!taskId.trim()) {
      return;
    }

    setLoading((current) => ({ ...current, fetch: true }));
    try {
      const nextTask = await request(`/api/tasks/${taskId}`);
      setTask(nextTask);
      logActivity("Task loaded", `${nextTask.id} -> ${nextTask.status}`);
    } catch (error) {
      logActivity("Task load failed", error.message);
    } finally {
      setLoading((current) => ({ ...current, fetch: false }));
    }
  }

  async function cancelTask() {
    if (!taskId.trim()) {
      return;
    }

    setLoading((current) => ({ ...current, cancel: true }));
    try {
      const cancelled = await request(`/api/tasks/${taskId}/cancel`, { method: "POST" });
      setTask(cancelled);
      logActivity("Task cancelled", `${cancelled.id} -> ${cancelled.status}`);
      await fetchAudit({ ...auditFilters, taskId: cancelled.id });
    } catch (error) {
      logActivity("Task cancel failed", error.message);
    } finally {
      setLoading((current) => ({ ...current, cancel: false }));
    }
  }

  async function fetchAudit(overrideFilters) {
    const filters = overrideFilters || auditFilters;
    setLoading((current) => ({ ...current, audit: true }));

    try {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) {
        if (value) {
          query.set(key, value);
        }
      }
      const events = await request(`/api/audit${query.toString() ? `?${query.toString()}` : ""}`);
      setAuditEvents(events);
      logActivity("Audit refreshed", `${events.length} event(s)`);
    } catch (error) {
      logActivity("Audit failed", error.message);
    } finally {
      setLoading((current) => ({ ...current, audit: false }));
    }
  }

  return (
    <div className="shell">
      <div className="background-grid" />
      <header className="hero">
        <div>
          <p className="eyebrow">Omni Platform</p>
          <h1>Control Deck</h1>
          <p className="hero-copy">
            Run scheduler tasks, launch collaborative agent flows, inspect execution status, and trace audit events
            against the live API.
          </p>
        </div>
        <div className="hero-card">
          <div className="hero-metric">
            <span>API</span>
            <strong>localhost:3000</strong>
          </div>
          <div className="hero-metric">
            <span>Web</span>
            <strong>localhost:5173</strong>
          </div>
          <div className="hero-metric">
            <span>Mode</span>
            <strong>Task + Omni PM</strong>
          </div>
        </div>
      </header>

      <main className="layout">
        <section className="panel panel-omni">
          <div className="panel-head">
            <div>
              <h2>Collaborative Task Window</h2>
              <p className="panel-copy">
                Prefer real Codex, Claude Code, and OpenClaw CLIs when available. Hybrid mode falls back to mock output
                when a local CLI is missing.
              </p>
            </div>
            <span className="pill">Omni PM</span>
          </div>
          <form onSubmit={runCollaborativeTask} className="omni-form-grid">
            <label className="span-3">
              <span>User Task</span>
              <textarea
                rows="4"
                value={omniForm.userTask}
                onChange={(event) => setOmniForm((current) => ({ ...current, userTask: event.target.value }))}
              />
            </label>
            <label>
              <span>Execution Mode</span>
              <select
                value={omniForm.agentMode}
                onChange={(event) => setOmniForm((current) => ({ ...current, agentMode: event.target.value }))}
              >
                {omniModeOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={omniForm.failClaude}
                onChange={(event) => setOmniForm((current) => ({ ...current, failClaude: event.target.checked }))}
              />
              <span>Simulate Claude Code failure</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={omniForm.failCodex}
                onChange={(event) => setOmniForm((current) => ({ ...current, failCodex: event.target.checked }))}
              />
              <span>Simulate Codex failure</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={omniForm.failOpenClaw}
                onChange={(event) => setOmniForm((current) => ({ ...current, failOpenClaw: event.target.checked }))}
              />
              <span>Simulate OpenClaw failure</span>
            </label>
            <button type="submit" className="button button-primary" disabled={loading.omni}>
              {loading.omni ? "Running..." : "Run Collaborative Flow"}
            </button>
          </form>

          {omniReport ? (
            <div className="omni-results">
              <div className="omni-summary-card">
                <div className="status-line">
                  <h3>Run Summary</h3>
                  <span className={`status status-${String(omniReport.finalStatus).toLowerCase()}`}>
                    {omniReport.finalStatus}
                  </span>
                </div>
                <dl className="details-grid">
                  <div>
                    <dt>Mode</dt>
                    <dd>{omniReport.agentMode}</dd>
                  </div>
                  <div>
                    <dt>Audit Events</dt>
                    <dd>{omniReport.auditLogs.length}</dd>
                  </div>
                </dl>
                <p className="summary-text">{omniReport.summary}</p>
              </div>

              <div className="omni-steps-grid">
                {omniReport.steps.map((step) => (
                  <article key={step.step} className="task-card omni-step-card">
                    <div className="status-line">
                      <h3>{step.step}</h3>
                      <span className={`status status-${String(step.status).toLowerCase()}`}>{step.status}</span>
                    </div>
                    <dl className="details-grid">
                      <div>
                        <dt>Requested Agent</dt>
                        <dd>{step.requestedAgent}</dd>
                      </div>
                      <div>
                        <dt>Actual Agent</dt>
                        <dd>{step.actualAgent || "-"}</dd>
                      </div>
                      <div>
                        <dt>Retry Count</dt>
                        <dd>{step.retryCount}</dd>
                      </div>
                      <div>
                        <dt>Fallback Used</dt>
                        <dd>{step.fallbackUsed ? "yes" : "no"}</dd>
                      </div>
                    </dl>
                    <div className="result-section">
                      <h4>Goal</h4>
                      <p className="step-goal">{step.goal}</p>
                    </div>
                    <div className="result-section">
                      <h4>Result</h4>
                      <code className="result-block">{step.result || step.error || "No output captured."}</code>
                    </div>
                  </article>
                ))}
              </div>
            </div>
          ) : (
            <div className="empty-state">
              Run a collaborative task to coordinate Claude Code, Codex, and OpenClaw through the Omni PM API.
            </div>
          )}
        </section>

        <section className="panel panel-form">
          <div className="panel-head">
            <h2>Create Task</h2>
            <span className="pill">Gateway</span>
          </div>
          <form onSubmit={createTask} className="form-grid">
            <label>
              <span>Title</span>
              <input
                value={taskForm.title}
                onChange={(event) => setTaskForm((current) => ({ ...current, title: event.target.value }))}
              />
            </label>
            <label>
              <span>Adapter</span>
              <select
                value={taskForm.adapter}
                onChange={(event) => setTaskForm((current) => ({ ...current, adapter: event.target.value }))}
              >
                {adapterOptions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <label className="span-2">
              <span>Description</span>
              <textarea
                rows="4"
                value={taskForm.description}
                onChange={(event) => setTaskForm((current) => ({ ...current, description: event.target.value }))}
              />
            </label>
            <label>
              <span>Priority</span>
              <input
                type="number"
                value={taskForm.priority}
                onChange={(event) => setTaskForm((current) => ({ ...current, priority: event.target.value }))}
              />
            </label>
            <label>
              <span>Max Attempts</span>
              <input
                type="number"
                value={taskForm.maxAttempts}
                onChange={(event) => setTaskForm((current) => ({ ...current, maxAttempts: event.target.value }))}
              />
            </label>
            <label className="span-2">
              <span>Timeout (ms)</span>
              <input
                type="number"
                value={taskForm.timeoutMs}
                onChange={(event) => setTaskForm((current) => ({ ...current, timeoutMs: event.target.value }))}
              />
            </label>
            <button type="submit" className="button button-primary" disabled={loading.create}>
              {loading.create ? "Creating..." : "Submit Task"}
            </button>
          </form>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Task Inspector</h2>
            <span className="pill">Scheduler</span>
          </div>
          <div className="toolbar">
            <input placeholder="Task ID" value={taskId} onChange={(event) => setTaskId(event.target.value)} />
            <button className="button" onClick={fetchTask} disabled={loading.fetch}>
              {loading.fetch ? "Loading..." : "Fetch"}
            </button>
            <button className="button button-danger" onClick={cancelTask} disabled={loading.cancel}>
              {loading.cancel ? "Cancelling..." : "Cancel"}
            </button>
          </div>
          {task ? (
            <div className="task-card">
              <div className="status-line">
                <h3>{task.title}</h3>
                <span className={`status status-${String(task.status).toLowerCase()}`}>{task.status}</span>
              </div>
              <dl className="details-grid">
                <div>
                  <dt>ID</dt>
                  <dd>{task.id}</dd>
                </div>
                <div>
                  <dt>Adapter</dt>
                  <dd>{task.adapter}</dd>
                </div>
                <div>
                  <dt>Attempts</dt>
                  <dd>{task.executions?.length || 0}</dd>
                </div>
                <div>
                  <dt>Last Error</dt>
                  <dd>{task.lastErrorMessage || "-"}</dd>
                </div>
              </dl>
              <div className="result-section">
                <h4>Last Result</h4>
                {task.lastResult ? (
                  <code className="result-block">{JSON.stringify(task.lastResult, null, 2)}</code>
                ) : (
                  <div className="empty-state result-empty">No result returned yet.</div>
                )}
              </div>
              {latestExecution ? (
                <div className="result-section">
                  <h4>Latest Execution</h4>
                  <dl className="details-grid execution-grid">
                    <div>
                      <dt>Execution ID</dt>
                      <dd>{latestExecution.id}</dd>
                    </div>
                    <div>
                      <dt>Status</dt>
                      <dd>{latestExecution.status}</dd>
                    </div>
                    <div>
                      <dt>Adapter Run ID</dt>
                      <dd>{latestExecution.adapterRunId || "-"}</dd>
                    </div>
                    <div>
                      <dt>Error</dt>
                      <dd>{latestExecution.errorMessage || "-"}</dd>
                    </div>
                  </dl>
                  {latestExecution.outputPayload ? (
                    <code className="result-block">{JSON.stringify(latestExecution.outputPayload, null, 2)}</code>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="empty-state">No task selected yet.</div>
          )}
        </section>

        <section className="panel panel-audit">
          <div className="panel-head">
            <h2>Audit Query</h2>
            <span className="pill">PostgreSQL / Memory</span>
          </div>
          <div className="filter-grid">
            <label>
              <span>Task ID</span>
              <input
                value={auditFilters.taskId}
                onChange={(event) => setAuditFilters((current) => ({ ...current, taskId: event.target.value }))}
              />
            </label>
            <label>
              <span>User ID</span>
              <input
                value={auditFilters.userId}
                onChange={(event) => setAuditFilters((current) => ({ ...current, userId: event.target.value }))}
              />
            </label>
            <label>
              <span>Action</span>
              <input
                value={auditFilters.action}
                onChange={(event) => setAuditFilters((current) => ({ ...current, action: event.target.value }))}
              />
            </label>
            <label>
              <span>Result</span>
              <input
                value={auditFilters.result}
                onChange={(event) => setAuditFilters((current) => ({ ...current, result: event.target.value }))}
              />
            </label>
          </div>
          <button className="button button-primary" onClick={() => fetchAudit()} disabled={loading.audit}>
            {loading.audit ? "Refreshing..." : "Refresh Audit"}
          </button>
          <div className="audit-list">
            {auditEvents.length > 0 ? (
              auditEvents.map((event) => (
                <article key={`${event.createdAt}-${event.eventType}-${event.message}`} className="audit-row">
                  <div className="audit-topline">
                    <strong>{event.eventType}</strong>
                    <span>{new Date(event.createdAt).toLocaleString()}</span>
                  </div>
                  <p>{event.message}</p>
                  <code>{JSON.stringify(event.metadata)}</code>
                </article>
              ))
            ) : (
              <div className="empty-state">No audit events returned.</div>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <h2>Activity Feed</h2>
            <span className="pill">UI</span>
          </div>
          <div className="feed">
            {activity.length > 0 ? (
              activity.map((item) => (
                <div key={item.id} className="feed-item">
                  <strong>{item.label}</strong>
                  <span>{item.details}</span>
                  <time>{item.createdAt}</time>
                </div>
              ))
            ) : (
              <div className="empty-state">Actions you trigger here will appear in this feed.</div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}

export default App;
