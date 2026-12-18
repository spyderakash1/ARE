import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

let catalogPromise;

function javaHome(environment) {
  if (environment.ARE_JAVA_HOME)
    return resolve(environment.ARE_JAVA_HOME);
  if (environment.JAVA_HOME)
    return resolve(environment.JAVA_HOME);
  const programFiles = environment.ProgramFiles ?? "C:\\Program Files";
  const java21 = join(programFiles, "Java", "jdk-21");
  if (process.platform === "win32" && existsSync(java21))
    return java21;
  return environment.JAVA_HOME;
}

function reaEnvironment(environment, root) {
  const toolsRoot = resolve(
    environment.ARE_TOOLS_ROOT ?? join(process.cwd(), "tools"),
  );
  const bundledJadxJar = join(
    toolsRoot,
    "jadx-headless-mcp-0.8.0-all.jar",
  );
  const jarPath = resolve(
    environment.ARE_JADX_JAR ??
      (existsSync(bundledJadxJar)
        ? bundledJadxJar
        : join(root, ".tools", "jadx-headless-mcp-0.8.0-all.jar")),
  );
  return {
    ...environment,
    ELECTRON_RUN_AS_NODE: "1",
    JAVA_HOME: javaHome(environment),
    GHIDRA_INSTALL_DIR:
      environment.ARE_GHIDRA_INSTALL_DIR ??
      environment.GHIDRA_INSTALL_DIR,
    JAVA_TOOL_OPTIONS:
      environment.ARE_JAVA_TOOL_OPTIONS ??
      "-Xms128m -XX:+UseSerialGC",
    REA_JADX_MCP_JAR: jarPath,
    REA_JADX_HEAP_MIB: environment.ARE_JADX_HEAP_MIB ?? "2048",
    REA_JADX_OPERATION_TIMEOUT_MS:
      environment.ARE_JADX_OPERATION_TIMEOUT_MS ?? "600000",
    REA_APKTOOL_COMMAND:
      environment.ARE_APKTOOL_COMMAND ??
      environment.REA_APKTOOL_COMMAND ??
      join(toolsRoot, "apktool.cmd"),
    REA_LOG_LEVEL: "silent",
  };
}

function runReaCliOutput(root, arguments_, environment) {
  return new Promise((resolveRun, reject) => {
    const child = spawn(
      environment.ARE_NODE_EXECUTABLE ?? process.execPath,
      [join(root, "scripts", "rea.mjs"), ...arguments_],
      {
        cwd: root,
        env: reaEnvironment(environment, root),
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `REA exited with code ${code}`));
        return;
      }
      resolveRun({ stdout, stderr });
    });
  });
}

function tableRows(section, heading, nextHeading) {
  const headingIndex = section.indexOf(heading);
  if (headingIndex < 0) return [];
  const start = section.indexOf("\n", headingIndex);
  const nextIndex =
    nextHeading === undefined
      ? section.length
      : section.indexOf(nextHeading, start);
  const block = section.slice(start, nextIndex < 0 ? section.length : nextIndex);
  return block
    .split(/\r?\n/u)
    .filter((line) => line.startsWith("|"))
    .slice(2)
    .map((line) =>
      line
        .slice(1, -1)
        .split("|")
        .map((value) => value.trim().replace(/^`|`$/gu, "")),
    )
    .filter((row) => row.length >= 4);
}

function parseFullCatalog(markdown) {
  const commands = [];
  const sections = markdown.split(/^# rea /gm).slice(1);
  for (const section of sections) {
    const [heading, ...rest] = section.split(/\r?\n/u);
    const command = heading.trim();
    if (command.startsWith("--"))
      continue;
    const body = rest.join("\n");
    const description = body
      .split(/\r?\n/u)
      .find((line) => line.trim().length > 0 && !line.startsWith("#")) ??
      "";
    const arguments_ = tableRows(body, "## Arguments", "## Options").map(
      ([name, type, required, descriptionText]) => ({
        name,
        type,
        required: required === "yes",
        description: descriptionText,
      }),
    );
    const options = tableRows(body, "## Options").map(
      ([flag, type, defaultValue, descriptionText]) => ({
        flag,
        type,
        default: defaultValue,
        description: descriptionText,
      }),
    );
    commands.push({
      name: command,
      description,
      arguments: arguments_,
      options,
    });
  }
  return commands;
}

function parseGlobalOptions(help) {
  const options = [];
  const lines = help.split(/\r?\n/u);
  for (const line of lines) {
    const match = line.match(
      /^  (--[^\s]+(?:,\s*--[^\s]+)*)(?:\s+<([^>]+)>)?\s{2,}(.*)$/u,
    );
    if (!match) continue;
    const flags = match[1].split(/,\s*/u);
    const placeholder = match[2];
    const description = match[3];
    const choices =
      placeholder?.includes("|") === true
        ? placeholder.split("|").map((choice) => choice.trim())
        : undefined;
    const type =
      choices !== undefined
        ? "enum"
        : placeholder === "array"
          ? "array"
          : placeholder === "n" ||
              placeholder === "value" ||
              placeholder === "integer"
            ? "number"
            : placeholder === undefined
              ? "boolean"
              : "string";
    const defaultMatch = description.match(/\(default:\s*([^)]+)\)/u);
    options.push({
      flag: flags[0],
      aliases: flags.slice(1),
      placeholder,
      type,
      choices,
      default: defaultMatch?.[1] ?? "",
      repeatable: /repeat the flag/u.test(description),
      description,
    });
  }
  return options;
}

function parseHelpCommand(help) {
  const usage = help
    .split(/\r?\n/u)
    .find((line) => line.startsWith("Usage:"))
    ?.replace(/^Usage:\s*/u, "") ??
    "";
  const arguments_ = [];
  const options = [];
  let section = "";
  for (const line of help.split(/\r?\n/u)) {
    if (line === "Arguments:")
      section = "arguments";
    else if (line === "Options:" || line === "Custom Global Options:" || line === "Global Options:")
      section = "options";
    else if (line.length === 0)
      continue;
    else if (section === "arguments") {
      const match = line.match(/^  (\S+)\s{2,}(.*)$/u);
      if (match)
        arguments_.push({
          name: match[1],
          description: match[2],
          required: !match[1].includes("["),
        });
    } else if (section === "options") {
      const match = line.match(
        /^  (--[^\s]+(?:,\s*--[^\s]+)*)(?:\s+<([^>]+)>)?\s{2,}(.*)$/u,
      );
      if (!match) continue;
      const flags = match[1].split(/,\s*/u);
      const placeholder = match[2];
      const description = match[3];
      const choices =
        placeholder?.includes("|") === true
          ? placeholder.split("|").map((choice) => choice.trim())
          : undefined;
      options.push({
        flag: flags[0],
        aliases: flags.slice(1),
        placeholder,
        type:
          choices !== undefined
            ? "enum"
            : placeholder === "array"
              ? "array"
              : placeholder === "n" ||
                  placeholder === "value" ||
                  placeholder === "integer"
                ? "number"
                : placeholder === undefined
                  ? "boolean"
                  : "string",
        choices,
        default:
          description.match(/\(default:\s*([^)]+)\)/u)?.[1] ?? "",
        repeatable: /repeat the flag/u.test(description),
        description,
      });
    }
  }
  return { usage, arguments: arguments_, options };
}

function mergeCommandHelp(command, help) {
  const optionMap = new Map(
    command.options.map((option) => [option.flag, option]),
  );
  for (const option of help.options) {
    const existing = optionMap.get(option.flag);
    optionMap.set(option.flag, {
      ...existing,
      ...option,
      default:
        option.default ||
        existing?.default ||
        "",
      description:
        option.description ||
        existing?.description ||
        "",
    });
  }
  const argumentMap = new Map(
    command.arguments.map((argument) => [argument.name, argument]),
  );
  return {
    ...command,
    usage: help.usage,
    arguments:
      help.arguments.length > 0
        ? help.arguments.map((argument) => ({
            ...argument,
            required:
              argumentMap.get(argument.name)?.required ??
              argument.required,
          }))
        : command.arguments,
    options: [...optionMap.values()],
  };
}

export async function getReaCliCatalog(environment = process.env, root) {
  if (catalogPromise !== undefined) return catalogPromise;
  catalogPromise = (async () => {
    const engineRoot = root ?? resolve(environment.ARE_ENGINE_ROOT ?? join(process.cwd(), "vendor", "rea"));
    const [full, help] = await Promise.all([
      runReaCliOutput(engineRoot, ["--llms-full"], environment),
      runReaCliOutput(engineRoot, ["--help"], environment),
    ]);
    const commands = parseFullCatalog(full.stdout);
    const commandMap = new Map(commands.map((command) => [command.name, command]));
    const helpCommandLines = help.stdout
      .split(/\r?\n/u)
      .map((line) => line.match(/^  ([a-z0-9-]+)\s{2,}(.*)$/u))
      .filter(Boolean);
    for (const match of helpCommandLines) {
      const name = match[1];
      const description = match[2];
      if (name.startsWith("--"))
        continue;
      if (!commandMap.has(name))
        commandMap.set(name, {
          name,
          description,
          arguments: [],
          options: [],
        });
    }
    return {
      commands: [...commandMap.values()].sort((left, right) =>
        left.name.localeCompare(right.name),
      ),
      globalOptions: parseGlobalOptions(help.stdout),
    };
  })();
  return catalogPromise;
}

export async function getReaCommandHelp(
  command,
  environment = process.env,
  root,
) {
  const engineRoot =
    root ??
    resolve(environment.ARE_ENGINE_ROOT ?? join(process.cwd(), "vendor", "rea"));
  const catalog = await getReaCliCatalog(environment, engineRoot);
  const commandDefinition = catalog.commands.find(
    (candidate) => candidate.name === command,
  );
  if (!commandDefinition)
    throw new Error(`Unknown REA CLI command: ${command}`);
  const commandWithGlobals = {
    ...commandDefinition,
    options: [
      ...commandDefinition.options,
      ...catalog.globalOptions,
    ],
  };
  const result = await runReaCliOutput(
    engineRoot,
    [command, "--help"],
    environment,
  );
  const help = parseHelpCommand(result.stdout);
  return mergeCommandHelp(commandWithGlobals, help);
}

export function runReaCliCommand(
  command,
  arguments_,
  options,
  environment = process.env,
  root,
  callbacks = {},
) {
  const engineRoot =
    root ??
    resolve(environment.ARE_ENGINE_ROOT ?? join(process.cwd(), "vendor", "rea"));
  const cliArguments = [command, ...arguments_];
  for (const [flag, value] of Object.entries(options)) {
    if (value === undefined || value === null || value === false)
      continue;
    if (value === true) {
      cliArguments.push(flag);
      continue;
    }
    const values = Array.isArray(value) ? value : [value];
    for (const item of values) {
      cliArguments.push(flag, String(item));
    }
  }
  const child = spawn(
    environment.ARE_NODE_EXECUTABLE ?? process.execPath,
    [join(engineRoot, "scripts", "rea.mjs"), ...cliArguments],
    {
      cwd: engineRoot,
      env: reaEnvironment(environment, engineRoot),
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    },
  );
  callbacks.onProcess?.(child);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => {
    const text = chunk.toString();
    stdout += text;
    callbacks.onStdout?.(text);
  });
  child.stderr.on("data", (chunk) => {
    const text = chunk.toString();
    stderr += text;
    callbacks.onStderr?.(text);
  });
  const promise = new Promise((resolveRun, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) =>
      resolveRun({ stdout, stderr, code, signal }),
    );
  });
  return { promise, child };
}
