import { useEffect, useMemo, useState } from "react";

const API = "http://127.0.0.1:43119";

function optionKey(option) {
  return option.flag;
}

function optionValue(option, value) {
  if (option.type === "array") {
    return Array.isArray(value)
      ? value
      : String(value ?? "")
          .split(/\r?\n/u)
          .map((item) => item.trim())
          .filter(Boolean);
  }
  if (option.type === "number") {
    return value === "" || value === undefined ? undefined : Number(value);
  }
  if (option.type === "boolean") {
    return value === true;
  }
  return value;
}

function CommandRunner() {
  const [catalog, setCatalog] = useState({ commands: [], globalOptions: [] });
  const [query, setQuery] = useState("");
  const [selectedCommandName, setSelectedCommandName] = useState();
  const [selectedCommand, setSelectedCommand] = useState();
  const [argumentValues, setArgumentValues] = useState({});
  const [optionValues, setOptionValues] = useState({});
  const [rawArguments, setRawArguments] = useState("");
  const [job, setJob] = useState();
  const [catalogError, setCatalogError] = useState("");
  const [helpError, setHelpError] = useState("");

  useEffect(() => {
    fetch(`${API}/commands/catalog`)
      .then((response) => {
        if (!response.ok) throw new Error("REA command catalog unavailable");
        return response.json();
      })
      .then((payload) => {
        setCatalog(payload);
        setSelectedCommandName((current) => current ?? payload.commands?.[0]?.name);
      })
      .catch((error) => setCatalogError(error.message));
  }, []);

  useEffect(() => {
    if (!selectedCommandName) return;
    setSelectedCommand(undefined);
    setHelpError("");
    fetch(`${API}/commands/${encodeURIComponent(selectedCommandName)}/help`)
      .then((response) => {
        if (!response.ok) throw new Error("REA command help unavailable");
        return response.json();
      })
      .then((payload) => {
        setSelectedCommand(payload);
        setArgumentValues({});
        setOptionValues(
          Object.fromEntries(
            payload.options
              .filter((option) => option.default !== "")
              .map((option) => [optionKey(option), option.default]),
          ),
        );
      })
      .catch((error) => setHelpError(error.message));
  }, [selectedCommandName]);

  useEffect(() => {
    if (!job?.id || job.status === "ready" || job.status === "error" || job.status === "cancelled")
      return;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(`${API}/jobs/${job.id}`);
        const payload = await response.json();
        setJob(payload.job);
      } catch {
        // Keep the last visible job state while the daemon is unavailable.
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [job?.id, job?.status]);

  const filteredCommands = useMemo(() => {
    const lowerQuery = query.toLowerCase();
    return catalog.commands.filter(
      (command) =>
        command.name.toLowerCase().includes(lowerQuery) ||
        command.description.toLowerCase().includes(lowerQuery),
    );
  }, [catalog, query]);

  async function runCommand() {
    if (!selectedCommand) return;
    const argumentsPayload = {};
    for (const argument of selectedCommand.arguments) {
      const value = argumentValues[argument.name];
      if (value === undefined || value === "")
        continue;
      argumentsPayload[argument.name] =
        argument.type === "array"
          ? String(value)
              .split(/\r?\n/u)
              .map((item) => item.trim())
              .filter(Boolean)
          : value;
    }
    const options = {};
    for (const option of selectedCommand.options) {
      const value = optionValues[optionKey(option)];
      const converted = optionValue(option, value);
      if (
        converted !== undefined &&
        converted !== "" &&
        converted !== false &&
        (!Array.isArray(converted) || converted.length > 0)
      ) {
        options[option.flag] = converted;
      }
    }
    const response = await fetch(`${API}/commands/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: selectedCommand.name,
        arguments: argumentsPayload,
        options,
        rawArguments: rawArguments
          .split(/\r?\n/u)
          .map((item) => item.trim())
          .filter(Boolean),
      }),
    });
    const payload = await response.json();
    if (!response.ok) {
      setJob({ status: "error", error: payload.error });
      return;
    }
    setJob(payload.job);
  }

  async function cancelCommand() {
    if (!job?.id) return;
    const response = await fetch(`${API}/jobs/${job.id}/cancel`, {
      method: "POST",
    });
    const payload = await response.json();
    if (response.ok) setJob(payload.job);
  }

  function browseArgument(argument) {
    const picker =
      argument.name.toLowerCase().includes("directory") ||
      argument.name.toLowerCase().includes("output")
        ? window.studio?.selectDirectory
        : window.studio?.selectFile;
    picker?.().then((path) => {
      if (path)
        setArgumentValues((current) => ({ ...current, [argument.name]: path }));
    });
  }

  function browseOption(option) {
    const picker =
      option.flag.toLowerCase().includes("output") ||
      option.flag.toLowerCase().includes("directory")
        ? window.studio?.selectDirectory
        : window.studio?.selectFile;
    picker?.().then((path) => {
      if (path)
        setOptionValues((current) => ({
          ...current,
          [optionKey(option)]: path,
        }));
    });
  }

  return (
    <section className="command-workbench">
      <aside className="command-list">
        <div className="command-list-heading">
          <span className="eyebrow">REA CLI catalog</span>
          <h1>All commands</h1>
          <p>{catalog.commands.length} commands discovered from REA.</p>
        </div>
        <input
          className="command-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search commands..."
        />
        <div className="command-scroll">
          {filteredCommands.map((command) => (
            <button
              key={command.name}
              className={selectedCommandName === command.name ? "active" : ""}
              onClick={() => setSelectedCommandName(command.name)}
            >
              <strong>{command.name}</strong>
              <span>{command.description}</span>
            </button>
          ))}
        </div>
      </aside>

      <article className="command-editor">
        {catalogError && <div className="error-banner">{catalogError}</div>}
        {helpError && <div className="error-banner">{helpError}</div>}
        {!selectedCommand && !helpError && (
          <div className="empty">Loading command definition...</div>
        )}
        {selectedCommand && (
          <>
            <div className="command-heading">
              <div>
                <span className="eyebrow">Command</span>
                <h1>rea {selectedCommand.name}</h1>
                <p>{selectedCommand.description}</p>
              </div>
              <button
                className="primary"
                onClick={runCommand}
                disabled={job?.status === "running"}
              >
                Run command
              </button>
            </div>

            {selectedCommand.arguments.length > 0 && (
              <div className="form-section">
                <h2>Arguments</h2>
                {selectedCommand.arguments.map((argument) => (
                  <label key={argument.name} className="field">
                    <span>
                      {argument.name}
                      {argument.required && <b> required</b>}
                    </span>
                    <small>{argument.description}</small>
                    <div className="field-row">
                      {argument.type === "array" ? (
                        <textarea
                          value={argumentValues[argument.name] ?? ""}
                          onChange={(event) =>
                            setArgumentValues((current) => ({
                              ...current,
                              [argument.name]: event.target.value,
                            }))
                          }
                          placeholder="One value per line"
                        />
                      ) : (
                        <input
                          value={argumentValues[argument.name] ?? ""}
                          onChange={(event) =>
                            setArgumentValues((current) => ({
                              ...current,
                              [argument.name]: event.target.value,
                            }))
                          }
                        />
                      )}
                      {(argument.name.toLowerCase().includes("path") ||
                        argument.name.toLowerCase().includes("directory") ||
                        argument.name.toLowerCase().includes("output")) && (
                        <button
                          type="button"
                          onClick={() => browseArgument(argument)}
                        >
                          Browse
                        </button>
                      )}
                    </div>
                  </label>
                ))}
              </div>
            )}

            {selectedCommand.options.length > 0 && (
              <div className="form-section">
                <h2>Options</h2>
                <div className="option-grid">
                  {selectedCommand.options.map((option) => (
                    <OptionControl
                      key={optionKey(option)}
                      option={option}
                      value={optionValues[optionKey(option)]}
                      onChange={(value) =>
                        setOptionValues((current) => ({
                          ...current,
                          [optionKey(option)]: value,
                        }))
                      }
                      onBrowse={() => browseOption(option)}
                    />
                  ))}
                </div>
              </div>
            )}

            <div className="form-section">
              <h2>Additional raw arguments</h2>
              <p>One argument per line. Use this for advanced CLI syntax not represented by the controls above.</p>
              <textarea
                className="raw-arguments"
                value={rawArguments}
                onChange={(event) => setRawArguments(event.target.value)}
                placeholder={"--example value\n--another"}
              />
            </div>

            <CommandOutput job={job} onCancel={cancelCommand} />
          </>
        )}
      </article>
    </section>
  );
}

function OptionControl({ option, value, onChange, onBrowse }) {
  if (option.type === "boolean") {
    return (
      <label className="option-control boolean">
        <input
          type="checkbox"
          checked={value === true}
          onChange={(event) => onChange(event.target.checked)}
        />
        <span>
          <strong>{option.flag}</strong>
          <small>{option.description}</small>
        </span>
      </label>
    );
  }
  if (option.choices?.length > 0) {
    return (
      <label className="option-control">
        <span>
          <strong>{option.flag}</strong>
          <small>{option.description}</small>
        </span>
        <select value={value ?? ""} onChange={(event) => onChange(event.target.value)}>
          <option value="">Not set</option>
          {option.choices.map((choice) => (
            <option key={choice} value={choice}>{choice}</option>
          ))}
        </select>
      </label>
    );
  }
  if (option.type === "array" || /json|inline/i.test(option.description)) {
    return (
      <label className="option-control">
        <span>
          <strong>{option.flag}</strong>
          <small>{option.description}</small>
        </span>
        <textarea
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value)}
          placeholder={option.type === "array" ? "One value per line" : "{}"}
        />
      </label>
    );
  }
  return (
    <label className="option-control">
      <span>
        <strong>{option.flag}</strong>
        <small>{option.description}</small>
      </span>
      <div className="field-row">
        <input
          type={option.type === "number" ? "number" : "text"}
          value={value ?? ""}
          onChange={(event) => onChange(event.target.value)}
        />
        {(option.flag.includes("path") ||
          option.flag.includes("output") ||
          option.flag.includes("directory")) && (
          <button type="button" onClick={onBrowse}>Browse</button>
        )}
      </div>
    </label>
  );
}

function CommandOutput({ job, onCancel }) {
  if (!job) return null;
  return (
    <div className="command-output">
      <div className="output-heading">
        <div>
          <span className={`run-status ${job.status}`}>{job.status}</span>
          {job.returncode !== undefined && <small>Exit {job.returncode}</small>}
        </div>
        {job.status === "running" && (
          <button className="secondary" onClick={onCancel}>Cancel</button>
        )}
      </div>
      {job.error && <div className="error-banner">{job.error}</div>}
      {job.stderr && (
        <pre className="stderr-output">{job.stderr}</pre>
      )}
      {job.stdout && (
        <pre className="stdout-output">{job.stdout}</pre>
      )}
      {job.raw && (
        <pre className="json-output">{JSON.stringify(job.raw, null, 2)}</pre>
      )}
    </div>
  );
}

export default CommandRunner;
