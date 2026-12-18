import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

export const DEFAULT_AI_CONFIG = Object.freeze({
  provider: "ollama",
  endpoint: "http://127.0.0.1:11434",
  model: "qwen2.5:3b",
  apiKey: "",
});

function configPath(environment = process.env) {
  const directory = environment.ARE_CONFIG_DIR
    ? resolve(environment.ARE_CONFIG_DIR)
    : join(homedir(), ".are");
  return join(directory, "local-ai.json");
}

function normalizeConfig(value) {
  const provider = value?.provider;
  if (provider !== "ollama" && provider !== "openai")
    throw new Error("Local AI provider must be ollama or openai");
  const endpoint = typeof value?.endpoint === "string" ? value.endpoint.trim() : "";
  const model = typeof value?.model === "string" ? value.model.trim() : "";
  const apiKey = typeof value?.apiKey === "string" ? value.apiKey : "";
  const normalized = {
    provider,
    endpoint: endpoint || DEFAULT_AI_CONFIG.endpoint,
    model: model || DEFAULT_AI_CONFIG.model,
    apiKey,
  };
  const parsedEndpoint = new URL(normalized.endpoint);
  if (parsedEndpoint.protocol !== "http:" && parsedEndpoint.protocol !== "https:")
    throw new Error("Local AI endpoint must use HTTP or HTTPS");
  return normalized;
}

export function readAiConfig(environment = process.env) {
  const path = configPath(environment);
  if (!existsSync(path))
    return { ...DEFAULT_AI_CONFIG };
  return normalizeConfig(JSON.parse(readFileSync(path, "utf8")));
}

export function writeAiConfig(config, environment = process.env) {
  const normalized = normalizeConfig(config);
  const path = configPath(environment);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(normalized, null, 2));
  return normalized;
}

function openAiUrl(config, path) {
  const endpoint = config.endpoint.replace(/\/+$/u, "");
  return endpoint.endsWith("/v1")
    ? `${endpoint}/${path}`
    : `${endpoint}/v1/${path}`;
}

function statusUrl(config) {
  return config.provider === "openai"
    ? openAiUrl(config, "models")
    : `${config.endpoint.replace(/\/+$/u, "")}/api/tags`;
}

function chatUrl(config) {
  return config.provider === "openai"
    ? openAiUrl(config, "chat/completions")
    : `${config.endpoint.replace(/\/+$/u, "")}/api/chat`;
}

export async function aiStatus(config = readAiConfig()) {
  const response = await fetch(statusUrl(config), {
    headers: config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {},
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) throw new Error(`Local AI returned HTTP ${response.status}`);
  return { available: true, provider: config.provider, model: config.model };
}

export async function critiqueWithAi(prompt, config = readAiConfig()) {
  const response = await fetch(
    chatUrl(config),
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.apiKey ? { authorization: `Bearer ${config.apiKey}` } : {}),
      },
      body: JSON.stringify(
        {
          model: config.model,
          stream: false,
          messages: [{ role: "user", content: prompt }],
        },
      ),
      signal: AbortSignal.timeout(120_000),
    },
  );
  if (!response.ok) throw new Error(`Local AI returned HTTP ${response.status}`);
  const payload = await response.json();
  const text =
    payload.message?.content ??
    payload.choices?.[0]?.message?.content ??
    "";
  return { provider: config.provider, model: config.model, response: text };
}
