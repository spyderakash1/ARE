import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

const JADX_JAR_SHA256 =
  "4b9a01c23845c123c217840182d2b5f2c26a7ca20dec3d08810b310fc80a2372";
const REA_NATIVE_SHA256 =
  "d1c385aa100e18d7154fb408a59b8ed3fad12b66a365ed4c0e01948f11421506";
const REA_MCP_PORT = 43120;
let reaServerProcess;
let reaClient;
let reaClientPromise;
let reaServerStderr = "";

function delay(milliseconds) {
  return new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));
}

export function engineRootFromEnvironment(environment = process.env) {
  return resolve(environment.ARE_ENGINE_ROOT ?? join(process.cwd(), "vendor", "rea"));
}

function jadxJarFromEnvironment(environment) {
  const toolsRoot = resolve(
    environment.ARE_TOOLS_ROOT ?? join(process.cwd(), "tools"),
  );
  const bundled = join(toolsRoot, "jadx-headless-mcp-0.8.0-all.jar");
  const vendored = join(
    engineRootFromEnvironment(environment),
    ".tools",
    "jadx-headless-mcp-0.8.0-all.jar",
  );
  return resolve(
    environment.ARE_JADX_JAR ??
      (existsSync(bundled) ? bundled : vendored),
  );
}

function javaHomeFromEnvironment(environment) {
  if (environment.ARE_JAVA_HOME)
    return resolve(environment.ARE_JAVA_HOME);
  const programFiles = environment.ProgramFiles ?? "C:\\Program Files";
  const java21 = join(programFiles, "Java", "jdk-21");
  if (process.platform === "win32" && existsSync(java21))
    return java21;
  return environment.JAVA_HOME;
}

function verifyJadxJar(jarPath) {
  if (!existsSync(jarPath))
    throw new Error(`REA JADX JAR is missing: ${jarPath}`);
  const hash = createHash("sha256").update(readFileSync(jarPath)).digest("hex");
  if (hash !== JADX_JAR_SHA256)
    throw new Error(`REA JADX JAR SHA-256 mismatch: ${jarPath}`);
}

function ensureReaNativeArtifact(environment) {
  if (process.platform !== "win32")
    return;
  const toolsRoot = resolve(
    environment.ARE_TOOLS_ROOT ?? join(process.cwd(), "tools"),
  );
  const source = join(toolsRoot, "rea-windows-x64.node");
  const manifest = join(toolsRoot, "manifest.json");
  const destinationRoot = join(
    engineRootFromEnvironment(environment),
    "native",
    "windows",
    "build",
  );
  if (!existsSync(source) || !existsSync(manifest))
    throw new Error(
      `REA Windows native artifact is missing from ${toolsRoot}`,
    );
  const hash = createHash("sha256").update(readFileSync(source)).digest("hex");
  if (hash !== REA_NATIVE_SHA256)
    throw new Error(`REA Windows native artifact SHA-256 mismatch: ${source}`);
  mkdirSync(destinationRoot, { recursive: true });
  const destinationAddon = join(destinationRoot, "rea-windows-x64.node");
  const destinationManifest = join(destinationRoot, "manifest.json");
  const addonMatches =
    existsSync(destinationAddon) &&
    createHash("sha256")
      .update(readFileSync(destinationAddon))
      .digest("hex") === hash;
  const manifestMatches =
    existsSync(destinationManifest) &&
    readFileSync(destinationManifest).equals(readFileSync(manifest));
  if (!addonMatches)
    copyFileSync(source, destinationAddon);
  if (!manifestMatches)
    copyFileSync(manifest, destinationManifest);
}

function startReaMcpServer(environment) {
  const root = engineRootFromEnvironment(environment);
  const jarPath = jadxJarFromEnvironment(environment);
  verifyJadxJar(jarPath);
  ensureReaNativeArtifact(environment);
  const port = Number(environment.ARE_REA_MCP_PORT ?? REA_MCP_PORT);
  const cli = join(root, "scripts", "rea.mjs");
  reaServerStderr = "";
  reaServerProcess = spawn(
    environment.ARE_NODE_EXECUTABLE ?? process.execPath,
    [cli, "mcp", "--http", "--port", String(port)],
    {
      cwd: root,
      env: {
        ...environment,
        ELECTRON_RUN_AS_NODE: "1",
        JAVA_HOME: javaHomeFromEnvironment(environment),
        JAVA_TOOL_OPTIONS:
          environment.ARE_JAVA_TOOL_OPTIONS ??
          "-Xms128m -XX:+UseSerialGC",
        REA_JADX_MCP_JAR: jarPath,
        REA_JADX_HEAP_MIB: environment.ARE_JADX_HEAP_MIB ?? "2048",
        REA_JADX_OPERATION_TIMEOUT_MS:
          environment.ARE_JADX_OPERATION_TIMEOUT_MS ?? "600000",
        REA_LOG_LEVEL: "silent",
      },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  reaServerProcess.stderr.on("data", (chunk) => {
    reaServerStderr += chunk.toString();
  });
  reaServerProcess.on("exit", () => {
    reaServerProcess = undefined;
    reaClient = undefined;
  });
  return { port, process: reaServerProcess };
}

async function connectReaMcpServer(environment) {
  const port = Number(environment.ARE_REA_MCP_PORT ?? REA_MCP_PORT);
  const url = new URL(`http://127.0.0.1:${String(port)}/mcp`);
  let lastError;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    if (reaServerProcess?.exitCode !== null)
      throw new Error(reaServerStderr.trim() || "REA MCP server exited");
    const client = new Client({ name: "are-studio", version: "1" });
    try {
      await client.connect(new StreamableHTTPClientTransport(url));
      reaClient = client;
      return client;
    } catch (error) {
      lastError = error;
      await client.close().catch(() => undefined);
      await delay(250);
    }
  }
  throw new Error(
    `REA MCP server did not become ready: ${lastError?.message ?? reaServerStderr.trim()}`,
  );
}

async function ensureReaMcpServer(environment) {
  if (reaClient !== undefined) return reaClient;
  if (reaClientPromise !== undefined) return reaClientPromise;
  reaClientPromise = (async () => {
    if (reaServerProcess === undefined)
      startReaMcpServer(environment);
    return connectReaMcpServer(environment);
  })();
  try {
    return await reaClientPromise;
  } finally {
    reaClientPromise = undefined;
  }
}

export async function inspectAndroidTarget(
  targetPath,
  environment = process.env,
  options = {},
) {
  const root = engineRootFromEnvironment(environment);
  if (!existsSync(join(root, "scripts", "rea.mjs")))
    throw new Error(`REA engine is missing: ${root}`);
  const client = await ensureReaMcpServer(environment);
  const view =
    typeof options.view === "string" && options.view.trim().length > 0
      ? JSON.parse(options.view)
      : options.view;
  const result = await client.callTool({
    name: "inspect_android_package",
    arguments: {
      path: targetPath,
      detail: options.detail ?? "complete",
      ...(view === undefined ? {} : { view }),
      ...(options.evidenceOutput === undefined
        ? {}
        : { evidence_output: options.evidenceOutput }),
    },
  }, {
    timeout: 600_000,
    maxTotalTimeout: 600_000,
  });
  const text = result.content.find((item) => item.type === "text")?.text;
  if (typeof text !== "string")
    throw new Error("REA MCP tool result omitted textual JSON");
  if (result.isError === true)
    throw new Error(text);
  return text;
}

export async function stopReaMcpServer() {
  await reaClient?.close().catch(() => undefined);
  reaClient = undefined;
  reaServerProcess?.kill();
  reaServerProcess = undefined;
}
