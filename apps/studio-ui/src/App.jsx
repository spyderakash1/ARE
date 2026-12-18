import { useEffect, useMemo, useState } from "react";
import CommandRunner from "./CommandRunner.jsx";

const API = "http://127.0.0.1:43119";

const NAVIGATION = [
  ["queue", "Queue"],
  ["evidence", "Evidence"],
  ["graph", "Correlation graph"],
  ["diff", "Visual diff"],
  ["export", "Case bundle"],
  ["commands", "Command runner"],
  ["settings", "Local AI"],
];

function statusLabel(job) {
  if (!job) return "No run";
  if (job.status === "running") return "Analyzing";
  if (job.status === "error") return "Failed";
  return "Ready";
}

function evidenceId(node) {
  return node.id ?? node.evidence_id ?? node.evidenceId;
}

function App() {
  const [view, setView] = useState("queue");
  const [jobs, setJobs] = useState([]);
  const [selectedJobId, setSelectedJobId] = useState();
  const [selectedEvidenceId, setSelectedEvidenceId] = useState();
  const [criticEnabled, setCriticEnabled] = useState(true);
  const [criticStatus, setCriticStatus] = useState("checking");
  const [aiConfig, setAiConfig] = useState({
    provider: "ollama",
    endpoint: "http://127.0.0.1:11434",
    model: "qwen2.5:3b",
    apiKey: "",
  });
  const [aiMessage, setAiMessage] = useState("");
  const [dropActive, setDropActive] = useState(false);
  const [diffBaseId, setDiffBaseId] = useState();
  const [diffCompareId, setDiffCompareId] = useState();
  const [diffResult, setDiffResult] = useState();
  const [exportResult, setExportResult] = useState();

  async function refresh() {
    try {
      const response = await fetch(`${API}/jobs`);
      if (!response.ok) throw new Error("Daemon unavailable");
      const payload = await response.json();
      setJobs(payload.jobs ?? []);
      setSelectedJobId((current) => current ?? payload.jobs?.[0]?.id);
    } catch {
      setJobs([]);
    }
  }

  async function checkCritic() {
    try {
      const response = await fetch(`${API}/ai/status`);
      const payload = await response.json();
      setCriticStatus(payload.available ? "online" : "offline");
    } catch {
      setCriticStatus("offline");
    }

  }

  async function loadAiConfig() {
    try {
      const response = await fetch(`${API}/ai/config`);
      const payload = await response.json();
      setAiConfig(payload);
    } catch {
      setAiMessage("Could not load local AI settings.");
    }
  }

  useEffect(() => {
    refresh();
    checkCritic();
    loadAiConfig();
    const timer = setInterval(refresh, 1500);
    return () => clearInterval(timer);
  }, []);

  const selectedJob = useMemo(
    () => jobs.find((job) => job.id === selectedJobId),
    [jobs, selectedJobId],
  );

  useEffect(() => {
    if (!selectedJob) return;
    setSelectedEvidenceId((current) =>
      selectedJob.evidence?.some((node) => evidenceId(node) === current)
        ? current
        : selectedJob.evidence?.[0]?.id,
    );
  }, [selectedJob]);

  async function startJob(path) {
    if (!path) return;
    const response = await fetch(`${API}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ path }),
    });
    const payload = await response.json();
    if (!response.ok) {
      alert(payload.error ?? "Unable to start analysis");
      return;
    }
    setSelectedJobId(payload.job.id);
    setView("queue");
    refresh();
  }

  async function pickFile() {
    const path = await window.studio?.selectFile();
    await startJob(path);
  }

  async function runCritic() {
    if (!selectedJob) return;
    setCriticStatus("running");
    const response = await fetch(`${API}/jobs/${selectedJob.id}/critic`, {
      method: "POST",
    });
    const payload = await response.json();
    setCriticStatus(response.ok ? "complete" : "offline");
    if (payload.verification) {
      setJobs((current) =>
        current.map((job) =>
          job.id === selectedJob.id
            ? { ...job, critic: payload.verification }
            : job,
        ),
      );
    }

  }

  async function saveAiConfig() {
    setAiMessage("Saving...");
    const response = await fetch(`${API}/ai/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(aiConfig),
    });
    const payload = await response.json();
    if (!response.ok) {
      setAiMessage(payload.error ?? "Could not save settings.");
      return;
    }
    setAiConfig(payload);
    setAiMessage("Settings saved.");
    checkCritic();
  }

  async function runDiff() {
    if (!diffBaseId || !diffCompareId) return;
    const response = await fetch(`${API}/diff`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ baseJobId: diffBaseId, compareJobId: diffCompareId }),
    });
    setDiffResult(await response.json());
  }

  async function exportBundle() {
    if (!selectedJob) return;
    const response = await fetch(`${API}/jobs/${selectedJob.id}/export`, {
      method: "POST",
    });
    setExportResult(await response.json());
  }

  function onDrop(event) {
    event.preventDefault();
    setDropActive(false);
    const file = event.dataTransfer.files?.[0];
    if (file?.path) startJob(file.path);
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <strong>ARE</strong>
            <span>Evidence-locked reverse engineering</span>
          </div>
        </div>
        <div className="topbar-actions">
          <button
            className={`critic-pill ${criticStatus}`}
            onClick={() => criticEnabled && runCritic()}
            title="Run the optional local critic"
          >
            <span className="status-dot" />
            Critic {criticStatus}
          </button>
          <label className="toggle">
            <input
              type="checkbox"
              checked={criticEnabled}
              onChange={(event) => setCriticEnabled(event.target.checked)}
            />
            <span />
            Local critic
          </label>
        </div>
      </header>

      <aside className="sidebar">
        <div className="sidebar-label">Workbench</div>
        {NAVIGATION.map(([key, label]) => (
          <button
            key={key}
            className={view === key ? "active" : ""}
            onClick={() => setView(key)}
          >
            <span>{key === "queue" ? "01" : key === "evidence" ? "02" : key === "graph" ? "03" : key === "diff" ? "04" : key === "export" ? "05" : key === "commands" ? "06" : "07"}</span>
            {label}
          </button>
        ))}
        <div className="sidebar-footer">
          <span>Engine</span>
          <strong>ARE local engine</strong>
          <small>Evidence + provenance preserved</small>
        </div>
      </aside>

      <main className="main">
        {view === "queue" && (
          <QueueView
            jobs={jobs}
            selectedJobId={selectedJobId}
            dropActive={dropActive}
            onPick={pickFile}
            onDrop={onDrop}
            onDragState={setDropActive}
            onSelect={setSelectedJobId}
          />
        )}
        {view === "evidence" && (
          <EvidenceView
            job={selectedJob}
            selectedEvidenceId={selectedEvidenceId}
            onSelectEvidence={setSelectedEvidenceId}
          />
        )}
        {view === "graph" && <GraphView job={selectedJob} />}
        {view === "diff" && (
          <DiffView
            jobs={jobs}
            baseId={diffBaseId}
            compareId={diffCompareId}
            result={diffResult}
            onBase={setDiffBaseId}
            onCompare={setDiffCompareId}
            onRun={runDiff}
          />
        )}
        {view === "export" && (
          <ExportView
            job={selectedJob}
            result={exportResult}
            onExport={exportBundle}
          />
        )}
        {view === "commands" && <CommandRunner />}
        {view === "settings" && (
          <AiSettingsView
            config={aiConfig}
            message={aiMessage}
            status={criticStatus}
            onChange={setAiConfig}
            onSave={saveAiConfig}
          />
        )}
      </main>
    </div>
  );
}

function QueueView({ jobs, selectedJobId, dropActive, onPick, onDrop, onDragState, onSelect }) {
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Triage queue</span>
          <h1>Bring a target into the evidence graph.</h1>
          <p>Drop an APK, binary, JS bundle, or capture. ARE runs locally and every claim stays linked to its source evidence.</p>
        </div>
        <button className="primary" onClick={onPick}>Choose target</button>
      </div>

      <div
        className={`dropzone ${dropActive ? "active" : ""}`}
        onDragOver={(event) => {
          event.preventDefault();
          onDragState(true);
        }}
        onDragLeave={() => onDragState(false)}
        onDrop={onDrop}
      >
        <div className="drop-icon">+</div>
        <strong>Drop a target here</strong>
        <span>or choose an APK, binary, JS bundle, PCAP, or JSON snapshot</span>
      </div>

      <div className="section-heading">
        <div>
          <span className="eyebrow">Recent runs</span>
          <h2>Analysis queue</h2>
        </div>
        <span>{jobs.length} runs</span>
      </div>

      <div className="job-table">
        <div className="job-row header">
          <span>Target</span><span>Status</span><span>Evidence</span><span>SHA-256</span>
        </div>
        {jobs.map((job) => (
          <button
            key={job.id}
            className={`job-row ${selectedJobId === job.id ? "selected" : ""}`}
            onClick={() => onSelect(job.id)}
          >
            <span>
              <strong>{job.name}</strong>
              <small>{job.path}</small>
            </span>
            <span>
              <i className={`status ${job.status}`} />
              {statusLabel(job)}
              {job.error && <small className="job-error">{job.error}</small>}
            </span>
            <span>{job.evidence?.length ?? 0} nodes</span>
            <code>{job.sha256?.slice(0, 16)}…</code>
          </button>
        ))}
        {jobs.length === 0 && (
          <div className="empty">No runs yet. Add a target to begin.</div>
        )}
      </div>
    </section>
  );
}

function EvidenceView({ job, selectedEvidenceId, onSelectEvidence }) {
  if (!job) return <EmptyView title="Select a run" text="Start an analysis from the queue." />;
  const evidence = job.evidence ?? [];
  const selected = evidence.find((node) => evidenceId(node) === selectedEvidenceId) ?? evidence[0];
  const findings = job.findings ?? [];

  return (
    <section className="workbench">
      <div className="workbench-header">
        <div>
          <span className="eyebrow">Investigation canvas</span>
          <h1>{job.name}</h1>
        </div>
        <span className={`run-status ${job.status}`}>{statusLabel(job)}</span>
      </div>
      <div className="canvas-grid">
        <aside className="evidence-tree">
          <div className="pane-title">Evidence nodes <span>{evidence.length}</span></div>
          {evidence.map((node) => (
            <button
              key={evidenceId(node)}
              className={evidenceId(node) === selectedEvidenceId ? "active" : ""}
              onClick={() => onSelectEvidence(evidenceId(node))}
            >
              <span className="node-kind">{node.kind ?? "evidence"}</span>
              <strong>{node.label ?? evidenceId(node)}</strong>
              <small>{evidenceId(node)?.slice(0, 18)}…</small>
            </button>
          ))}
        </aside>

        <article className="source-pane">
          <div className="pane-title">Grounded source</div>
          {selected ? (
            <>
              <div className="source-meta">
                <span>{selected.kind}</span>
                <code>{evidenceId(selected)}</code>
              </div>
              <h2>{selected.label}</h2>
              <p>{selected.summary}</p>
              <pre>{selected.content ?? selected.raw ?? "No source snippet was returned."}</pre>
            </>
          ) : (
            <div className="empty">No evidence nodes were returned.</div>
          )}
        </article>

        <aside className="claim-pane">
          <div className="pane-title">Claim gate <span>{findings.length}</span></div>
          {findings.map((finding) => (
            <div key={finding.id} className={`claim ${finding.status}`}>
              <div>
                <span>{finding.status === "verified" ? "Grounded" : "Quarantined"}</span>
                <strong>{finding.title}</strong>
              </div>
              <p>{finding.summary}</p>
              <small>{finding.evidence_ids?.join(", ") || "No evidence reference"}</small>
            </div>
          ))}
          {findings.length === 0 && (
            <div className="empty">No findings were returned by ARE.</div>
          )}
        </aside>
      </div>
    </section>
  );
}

function GraphView({ job }) {
  if (!job) return <EmptyView title="Select a run" text="Start an analysis from the queue." />;
  const evidence = job.evidence ?? [];
  const nodes = evidence.slice(0, 12);
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Correlation graph</span>
          <h1>Static evidence, linked by provenance.</h1>
          <p>Nodes are derived from the ARE result contract and retain their evidence IDs.</p>
        </div>
      </div>
      <div className="graph-card">
        <svg viewBox="0 0 1000 560" role="img" aria-label="Evidence correlation graph">
          {nodes.map((node, index) => {
            const x = 120 + (index % 4) * 250;
            const y = 90 + Math.floor(index / 4) * 180;
            return (
              <g key={evidenceId(node)}>
                {index > 0 && (
                  <line
                    x1={120 + ((index - 1) % 4) * 250}
                    y1={90 + Math.floor((index - 1) / 4) * 180}
                    x2={x}
                    y2={y}
                    className="edge"
                  />
                )}
                <circle cx={x} cy={y} r="42" className="graph-node" />
                <text x={x} y={y - 4} textAnchor="middle">{node.kind?.slice(0, 8) ?? "EV"}</text>
                <text x={x} y={y + 15} textAnchor="middle" className="graph-id">{evidenceId(node)?.slice(0, 10)}</text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

function DiffView({ jobs, baseId, compareId, result, onBase, onCompare, onRun }) {
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Visual diff</span>
          <h1>Compare two evidence snapshots.</h1>
          <p>Added, removed, and modified evidence are grouped by stable evidence IDs and content hashes.</p>
        </div>
      </div>
      <div className="diff-controls">
        <select value={baseId ?? ""} onChange={(event) => onBase(event.target.value)}>
          <option value="">Baseline run</option>
          {jobs.map((job) => <option key={job.id} value={job.id}>{job.name}</option>)}
        </select>
        <span>→</span>
        <select value={compareId ?? ""} onChange={(event) => onCompare(event.target.value)}>
          <option value="">Compare run</option>
          {jobs.map((job) => <option key={job.id} value={job.id}>{job.name}</option>)}
        </select>
        <button className="primary" onClick={onRun}>Run diff</button>
      </div>
      {result && (
        <div className="diff-grid">
          <DiffCard title="Added" items={result.added} tone="added" />
          <DiffCard title="Removed" items={result.removed} tone="removed" />
          <DiffCard title="Modified" items={result.modified} tone="modified" />
        </div>
      )}
    </section>
  );
}

function DiffCard({ title, items = [], tone }) {
  return (
    <article className={`diff-card ${tone}`}>
      <h2>{title} <span>{items.length}</span></h2>
      {items.map((item) => <code key={item.id ?? item}>{item.id ?? item}</code>)}
      {items.length === 0 && <small>No changes</small>}
    </article>
  );
}

function ExportView({ job, result, onExport }) {
  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Case bundle</span>
          <h1>Export a verifiable handoff.</h1>
          <p>Package the ARE result, evidence manifest, tool versions, limitations, and SHA-256 digests.</p>
        </div>
        <button className="primary" onClick={onExport} disabled={!job}>Export bundle</button>
      </div>
      <div className="export-card">
        <div className="export-icon">B</div>
        <div>
          <h2>{job?.name ?? "No selected run"}</h2>
          <p>{job?.sha256 ?? "Select a completed run to export."}</p>
        </div>
      </div>
      {result?.bundlePath && (
        <div className="success-banner">
          Bundle created at <code>{result.bundlePath}</code>
        </div>
      )}
    </section>
  );
}

function AiSettingsView({ config, message, status, onChange, onSave }) {
  function update(field, value) {
    onChange({ ...config, [field]: value });
  }

  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <span className="eyebrow">Local model connection</span>
          <h1>Connect an AI model without uploading evidence.</h1>
          <p>ARE sends only the selected evidence and finding payload to your configured local endpoint. The deterministic verifier always remains active.</p>
        </div>
      </div>
      <div className="settings-card">
        <label>
          Provider
          <select value={config.provider} onChange={(event) => update("provider", event.target.value)}>
            <option value="ollama">Ollama local API</option>
            <option value="openai">OpenAI-compatible local API</option>
          </select>
        </label>
        <label>
          Endpoint
          <input
            value={config.endpoint}
            onChange={(event) => update("endpoint", event.target.value)}
            placeholder={config.provider === "ollama" ? "http://127.0.0.1:11434" : "http://127.0.0.1:8000"}
          />
        </label>
        <label>
          Model
          <input
            value={config.model}
            onChange={(event) => update("model", event.target.value)}
            placeholder="qwen2.5:3b"
          />
        </label>
        <label>
          API key (optional)
          <input
            type="password"
            value={config.apiKey}
            onChange={(event) => update("apiKey", event.target.value)}
            placeholder="Only for local servers that require one"
          />
        </label>
        <div className="settings-actions">
          <button className="primary" onClick={onSave}>Save and test</button>
          <span className={`model-status ${status}`}>
            <i /> {status === "online" ? "Local model reachable" : status === "checking" ? "Checking..." : "Local model unavailable"}
          </span>
        </div>
        {message && <div className="settings-message">{message}</div>}
      </div>
      <div className="privacy-note">
        <strong>Privacy boundary</strong>
        <p>ARE does not send evidence to a cloud service unless you explicitly configure a remote endpoint. Use loopback addresses for local-only operation.</p>
      </div>
    </section>
  );
}

function EmptyView({ title, text }) {
  return (
    <section className="empty-page">
      <span className="eyebrow">ARE</span>
      <h1>{title}</h1>
      <p>{text}</p>
    </section>
  );
}

export default App;
