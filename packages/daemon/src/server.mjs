import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { verifyEvidenceReferences } from "../../verifier/src/verifier.mjs";
import {
  inspectAndroidTarget,
  engineRootFromEnvironment,
  stopReaMcpServer,
} from "../../engine-adapter/src/adapter.mjs";
import {
  aiStatus,
  critiqueWithAi,
  readAiConfig,
  writeAiConfig,
} from "../../local-ai/src/provider.mjs";
import {
  getReaCliCatalog,
  getReaCommandHelp,
  runReaCliCommand,
} from "../../engine-adapter/src/cli.mjs";

const port = Number(process.env.ARE_DAEMON_PORT ?? 43119);
const engineRoot = engineRootFromEnvironment();
const jobs = new Map();

function hashText(value) {
  return createHash("sha256").update(value).digest("hex");
}

function publicJob(job) {
  const { process: process_, ...publicValue } = job;
  return publicValue;
}

function json(response, status, value) {
  response.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    request.on("data", (chunk) => {
      chunks.push(Buffer.from(chunk));
      if (chunks.reduce((size, item) => size + item.length, 0) > 1_000_000)
        reject(new Error("Request body exceeds 1 MB"));
    });
    request.on("end", () => {
      try {
        const body = Buffer.concat(chunks).toString("utf8");
        resolveBody(body.length === 0 ? {} : JSON.parse(body));
      } catch (error) {
        const body = Buffer.concat(chunks).toString("utf8");
        reject(
          new Error(
            `Invalid JSON request: ${error.message}; body=${JSON.stringify(body.slice(0, 160))}`,
          ),
        );
      }
    });
  });
}

function normalizeEvidence(payload, targetSha256) {
  const candidates = payload?.evidence ?? payload?.result?.evidence ?? payload?.data?.evidence;
  const evidence = Array.isArray(candidates)
    ? candidates
    : Array.isArray(payload?.observations)
      ? payload.observations
      : [];
  const normalized = evidence.map((node, index) => {
    const raw = typeof node === "string" ? { summary: node } : node ?? {};
    const id = raw.id ?? raw.evidence_id ?? raw.evidenceId ?? `ev_${hashText(JSON.stringify(raw)).slice(0, 24)}`;
    return {
      id,
      kind: raw.kind ?? raw.type ?? "evidence",
      label: raw.label ?? raw.name ?? raw.title ?? `Evidence ${index + 1}`,
      summary: raw.summary ?? raw.description ?? raw.text ?? "ARE evidence node",
      content: raw.content ?? raw.snippet ?? raw.code ?? raw.source,
      raw: raw.raw,
      sha256: raw.sha256 ?? raw.hash,
      offset: raw.offset,
      references: raw.references ?? raw.evidence_ids ?? [],
    };
  });
  if (normalized.length === 0) {
    const upstreamEvidenceId =
      payload?.evidence_id ?? payload?.evidenceId ?? payload?.id;
    normalized.push({
      id:
        typeof upstreamEvidenceId === "string"
          ? upstreamEvidenceId
          : `ev_${(targetSha256 || hashText(JSON.stringify(payload))).slice(0, 24)}`,
      kind: payload?.subject?.identity?.kind ?? "artifact",
      label:
        payload?.subject?.name ??
        basename(payload?.callerInputPath ?? "target"),
      summary:
        payload?.operation === "inspect_android_package"
          ? "REA MCP Android package evidence"
          : "The target artifact was analyzed by ARE.",
      content: JSON.stringify(payload, null, 2),
      sha256: targetSha256,
      references: [],
    });
  }
  return normalized;
}

function normalizeFindings(payload, evidence) {
  const candidates = payload?.findings ?? payload?.claims ?? payload?.result?.findings;
  const findings = Array.isArray(candidates)
    ? candidates
    : payload?.answer ?? payload?.summary
      ? [{ title: "ARE analysis summary", summary: payload.answer ?? payload.summary }]
      : [];
  const evidenceIds = new Set(evidence.map((node) => node.id));
  return findings.map((finding, index) => {
    const raw = typeof finding === "string" ? { title: finding } : finding ?? {};
    const refs = Array.isArray(raw.evidence_ids)
      ? raw.evidence_ids
      : Array.isArray(raw.evidenceIds)
        ? raw.evidenceIds
        : Array.isArray(raw.evidence)
          ? raw.evidence.filter((id) => typeof id === "string")
          : [];
    const missing = refs.filter((id) => !evidenceIds.has(id));
    return {
      id: raw.id ?? raw.finding_id ?? `finding_${index + 1}`,
      title: raw.title ?? raw.claim ?? raw.name ?? `Finding ${index + 1}`,
      summary: raw.summary ?? raw.description ?? raw.text ?? "ARE finding",
      evidence_ids: refs,
      status: refs.length > 0 && missing.length === 0 ? "verified" : "quarantined",
      missing_evidence_ids: missing,
    };
  });
}

function parseEngineOutput(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return { summary: trimmed };
      }
    }
    return { summary: trimmed };
  }
}

async function runEngine(job) {
  job.status = "running";
  job.started_at = new Date().toISOString();
  try {
    const stdout = await inspectAndroidTarget(job.path);
    const payload = parseEngineOutput(stdout);
    payload.callerInputPath = job.path;
    job.raw = payload;
    job.evidence = normalizeEvidence(payload, job.sha256);
    job.findings = normalizeFindings(payload, job.evidence);
    job.verification = verifyEvidenceReferences({ evidence: job.evidence, findings: job.findings });
    job.status = "ready";
    job.completed_at = new Date().toISOString();
  } catch (error) {
    job.status = "error";
    job.error = error.message;
    job.completed_at = new Date().toISOString();
  }
}

async function runCliJob(job) {
  job.status = "running";
  job.started_at = new Date().toISOString();
  job.stdout = "";
  job.stderr = "";
  try {
    if (job.command === "inspect-android-package" && job.path) {
      const detail =
        typeof job.options["--detail"] === "string"
          ? job.options["--detail"]
          : "complete";
      const view =
        typeof job.options["--view"] === "string"
          ? job.options["--view"]
          : undefined;
      const evidenceOutput =
        typeof job.options["--evidence_output"] === "string"
          ? job.options["--evidence_output"]
          : undefined;
      const stdout = await inspectAndroidTarget(job.path, process.env, {
        detail,
        view,
        evidenceOutput,
      });
      job.stdout = stdout;
      job.returncode = 0;
      const payload = parseEngineOutput(stdout);
      payload.callerInputPath = job.path;
      job.raw = payload;
      job.evidence = normalizeEvidence(payload, job.sha256 ?? "");
      job.findings = normalizeFindings(payload, job.evidence);
      job.verification = verifyEvidenceReferences({
        evidence: job.evidence,
        findings: job.findings,
      });
      job.status = "ready";
      return;
    }
    const run = runReaCliCommand(
      job.command,
      job.arguments,
      job.options,
      process.env,
      engineRoot,
      {
        onProcess: (process_) => {
          job.process = process_;
        },
        onStdout: (text) => {
          job.stdout += text;
        },
        onStderr: (text) => {
          job.stderr += text;
        },
      },
    );
    const result = await run.promise;
    job.process = undefined;
    job.returncode = result.code;
    job.signal = result.signal;
    const payload = parseEngineOutput(result.stdout);
    payload.callerInputPath = job.path;
    job.raw = payload;
    job.evidence = normalizeEvidence(payload, job.sha256 ?? "");
    job.findings = normalizeFindings(payload, job.evidence);
    job.verification = verifyEvidenceReferences({
      evidence: job.evidence,
      findings: job.findings,
    });
    if (result.code !== 0) {
      job.status = "error";
      job.error =
        result.stderr.trim() ||
        result.stdout.trim() ||
        `REA exited with code ${String(result.code)}`;
    } else {
      job.status = "ready";
    }
  } catch (error) {
    job.status = "error";
    job.error = error.message;
  } finally {
    job.process = undefined;
    job.completed_at = new Date().toISOString();
  }
}

function createJob(path) {
  const target = resolve(path);
  if (!existsSync(target) || !statSync(target).isFile()) {
    throw new Error("Target path does not exist or is not a file");
  }
  const targetBytes = readFileSync(target);
  const sha256 = createHash("sha256").update(targetBytes).digest("hex");
  const job = {
    id: `job_${randomUUID()}`,
    name: basename(target),
    path: target,
    sha256,
    status: "queued",
    evidence: [],
    findings: [],
    created_at: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  void runEngine(job);
  return job;
}

async function createCliJob(body) {
  const catalog = await getReaCliCatalog(process.env, engineRoot);
  const commandDefinition = catalog.commands.find(
    (command) => command.name === body.command,
  );
  if (!commandDefinition)
    throw new Error(`Unknown REA CLI command: ${body.command}`);

  const argumentValues = body.arguments ?? {};
  const positionalArguments = [];
  for (const argument of commandDefinition.arguments) {
    const value = argumentValues[argument.name];
    if (argument.required && (value === undefined || value === ""))
      throw new Error(`Missing required argument: ${argument.name}`);
    if (value === undefined || value === "")
      continue;
    const values = Array.isArray(value) ? value : [value];
    positionalArguments.push(...values.map(String));
  }
  const rawArguments = Array.isArray(body.rawArguments)
    ? body.rawArguments.map(String)
    : [];
  const options = { ...(body.options ?? {}) };
  const specialCommands = new Set([
    "mcp",
    "setup",
    "update",
    "environment-serve",
    "capture-desktop-application",
  ]);
  if (
    !specialCommands.has(body.command) &&
    options["--format"] === undefined &&
    options["--json"] === undefined &&
    options["--help"] === undefined &&
    options["--schema"] === undefined &&
    options["--llms"] === undefined &&
    options["--llms-full"] === undefined &&
    options["--version"] === undefined
  ) {
    options["--json"] = true;
  }

  const targetPath =
    typeof body.targetPath === "string"
      ? body.targetPath
      : positionalArguments.find((value) => {
          try {
            return existsSync(resolve(value)) && statSync(resolve(value)).isFile();
          } catch {
            return false;
          }
        });
  const target = targetPath ? resolve(targetPath) : undefined;
  const sha256 =
    target && existsSync(target) && statSync(target).isFile()
      ? createHash("sha256").update(readFileSync(target)).digest("hex")
      : undefined;
  const job = {
    id: `job_${randomUUID()}`,
    name: body.name ?? body.command,
    command: body.command,
    arguments: [...positionalArguments, ...rawArguments],
    options,
    path: target,
    sha256,
    status: "queued",
    stdout: "",
    stderr: "",
    evidence: [],
    findings: [],
    created_at: new Date().toISOString(),
  };
  jobs.set(job.id, job);
  void runCliJob(job);
  return job;
}

function diffJobs(base, compare) {
  const baseEvidence = new Map((base.evidence ?? []).map((node) => [node.id, node]));
  const compareEvidence = new Map((compare.evidence ?? []).map((node) => [node.id, node]));
  const added = [...compareEvidence.values()].filter((node) => !baseEvidence.has(node.id));
  const removed = [...baseEvidence.values()].filter((node) => !compareEvidence.has(node.id));
  const modified = [...compareEvidence.values()].filter((node) => {
    const previous = baseEvidence.get(node.id);
    return previous && JSON.stringify(previous) !== JSON.stringify(node);
  });
  return {
    base: base.id,
    compare: compare.id,
    added,
    removed,
    modified,
  };
}

function exportJob(job) {
  const root = resolve(process.env.ARE_EXPORT_ROOT ?? join(process.cwd(), "case-bundles"));
  const folder = join(root, `${job.name.replace(/[^a-z0-9_-]/gi, "_")}_${job.id.slice(4, 12)}`);
  mkdirSync(folder, { recursive: true });
  const manifest = {
    schema: "are-bundle-v1",
    generated_at: new Date().toISOString(),
    target: { name: job.name, path: job.path, sha256: job.sha256 },
    engine: { root: engineRoot, command: "inspect-android-package" },
    evidence_count: job.evidence?.length ?? 0,
    finding_count: job.findings?.length ?? 0,
  };
  writeFileSync(join(folder, "manifest.json"), JSON.stringify(manifest, null, 2));
  writeFileSync(join(folder, "evidence.json"), JSON.stringify(job.evidence ?? [], null, 2));
  writeFileSync(join(folder, "findings.json"), JSON.stringify(job.findings ?? [], null, 2));
  writeFileSync(join(folder, "verification.json"), JSON.stringify(job.verification ?? {}, null, 2));
  writeFileSync(join(folder, "engine-result.json"), JSON.stringify(job.raw ?? {}, null, 2));
  writeFileSync(join(folder, "sha256s.txt"), `${job.sha256}  ${job.name}\n`);
  writeFileSync(
    join(folder, "report.md"),
    `# ARE case bundle\n\nTarget: ${job.name}\n\nSHA-256: ${job.sha256}\n\nEvidence nodes: ${job.evidence?.length ?? 0}\n\nFindings: ${job.findings?.length ?? 0}\n`,
  );
  return folder;
}

async function critic(job) {
  const prompt = [
    "Act only as a critic. Refute unsupported claims against the evidence IDs below.",
    "Return JSON with verified and quarantined arrays.",
    JSON.stringify({ evidence: job.evidence, findings: job.findings }),
  ].join("\n");
  const result = await critiqueWithAi(prompt);
  return {
    model: result.model,
    provider: result.provider,
    response: result.response,
    deterministic: job.verification,
  };
}

const server = createServer(async (request, response) => {
  const url = new URL(request.url ?? "/", `http://${request.headers.host ?? "127.0.0.1"}`);
  if (request.method === "OPTIONS") {
    response.writeHead(204, {
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET,POST,OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    response.end();
    return;
  }
  try {
    if (request.method === "GET" && url.pathname === "/health") {
      json(response, 200, {
        ok: true,
        engineRoot,
        engine: "rea-mcp",
        jobs: jobs.size,
      });
      return;
    }
    if (request.method === "GET" && url.pathname === "/ai/config") {
      json(response, 200, readAiConfig());
      return;
    }
    if (request.method === "POST" && url.pathname === "/ai/config") {
      const body = await readJson(request);
      json(response, 200, writeAiConfig(body));
      return;
    }
    if (request.method === "GET" && url.pathname === "/ai/status") {
      try {
        json(response, 200, await aiStatus());
      } catch (error) {
        json(response, 200, { available: false, error: error.message });
      }
      return;
    }
    if (request.method === "GET" && url.pathname === "/jobs") {
      json(response, 200, { jobs: [...jobs.values()].map(publicJob) });
      return;
    }
    if (request.method === "GET" && url.pathname === "/commands/catalog") {
      json(response, 200, await getReaCliCatalog(process.env, engineRoot));
      return;
    }
    const commandHelpMatch = url.pathname.match(/^\/commands\/([^/]+)\/help$/);
    if (request.method === "GET" && commandHelpMatch) {
      const command = decodeURIComponent(commandHelpMatch[1]);
      json(
        response,
        200,
        await getReaCommandHelp(command, process.env, engineRoot),
      );
      return;
    }
    if (request.method === "POST" && url.pathname === "/commands/run") {
      const body = await readJson(request);
      const job = await createCliJob(body);
      json(response, 202, { job: publicJob(job) });
      return;
    }
    if (request.method === "POST" && url.pathname === "/jobs") {
      const body = await readJson(request);
      const job = createJob(body.path);
      json(response, 202, { job: publicJob(job) });
      return;
    }
    const jobMatch = url.pathname.match(
      /^\/jobs\/([^/]+)(\/critic|\/export|\/cancel)?$/,
    );
    if (jobMatch) {
      const job = jobs.get(jobMatch[1]);
      if (!job) {
        json(response, 404, { error: "Job not found" });
        return;
      }
      if (request.method === "POST" && jobMatch[2] === "/critic") {
        try {
          const verification = await critic(job);
          job.critic = verification;
          json(response, 200, { verification });
        } catch (error) {
          json(response, 503, { error: error.message });
        }
        return;
      }
      if (request.method === "POST" && jobMatch[2] === "/export") {
        json(response, 200, { bundlePath: exportJob(job) });
        return;
      }
      if (request.method === "POST" && jobMatch[2] === "/cancel") {
        if (job.process) {
          job.process.kill();
          job.status = "cancelled";
          job.error = "Cancelled by user";
          job.completed_at = new Date().toISOString();
        }
        json(response, 200, { job: publicJob(job) });
        return;
      }
      if (request.method === "GET" && !jobMatch[2]) {
        json(response, 200, { job: publicJob(job) });
        return;
      }
    }
    if (request.method === "POST" && url.pathname === "/diff") {
      const body = await readJson(request);
      const base = jobs.get(body.baseJobId);
      const compare = jobs.get(body.compareJobId);
      if (!base || !compare) {
        json(response, 404, { error: "Both jobs are required" });
        return;
      }
      json(response, 200, diffJobs(base, compare));
      return;
    }
    json(response, 404, { error: "Not found" });
  } catch (error) {
    json(response, 500, { error: error.message });
  }
});

server.listen(port, "127.0.0.1", () => {
  console.log(`ARE daemon listening on http://127.0.0.1:${port}`);
});

process.once("SIGINT", () => {
  void stopReaMcpServer().finally(() => process.exit(130));
});

process.once("SIGTERM", () => {
  void stopReaMcpServer().finally(() => process.exit(143));
});
