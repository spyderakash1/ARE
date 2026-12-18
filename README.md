# ARE - Advanced Reverse Engineering

ARE is a desktop-first, evidence-locked reverse-engineering workbench. It keeps the product UI, schemas, verifier, local model connection, and case-bundle contract independent from any third-party engine.

## What it adds

- Drag-and-drop target queue for APKs, binaries, JS bundles, PCAPs, and JSON snapshots
- Dynamic GUI for every REA CLI command and option
- Command search, argument controls, option controls, raw argument passthrough, live output, and cancellation
- Evidence tree, grounded source viewer, and claim quarantine gate
- Correlation graph derived from ARE evidence IDs
- Snapshot diff for two ARE runs
- Optional local Ollama critic for unsupported claim challenges
- Configurable OpenAI-compatible local-model endpoint
- Verifiable case-bundle export with SHA-256 manifest

## Run

Install Node.js 22.23.4 or newer, then:

```powershell
corepack npm install
corepack npm run dev
```

If `corepack` is not recognized in PowerShell, use the project launcher instead:

```powershell
.\run-dev.cmd
```

The launcher downloads the pinned Node.js runtime into `.tools` on first use,
then starts ARE without requiring a global Node.js or Corepack installation.

The desktop shell starts the local daemon on `127.0.0.1:43119`. The daemon
starts REA's own streamable HTTP MCP server, connects with the official MCP
client, and calls `inspect_android_package` through that server. The vendored
engine remains isolated in `vendor/rea`.

The **Command runner** page reads REA's complete CLI manifest, renders command
arguments and options, and executes the selected command through the local
daemon. Global options and command-specific choices are discovered from REA,
and advanced syntax remains available through raw arguments.

## Validate

```powershell
corepack npm run check
corepack npm run build
```

## Required engine build and Android provider

The daemon invokes `vendor/rea/scripts/rea.mjs` through the ARE engine adapter. Build the vendored runtime once:

```powershell
Set-Location vendor\rea
corepack npm ci
corepack npm run build:direct
```

Android APK analysis requires Java 21 and the pinned
`jadx-headless-mcp-0.8.0-all.jar`. ARE verifies the JAR SHA-256 before starting
REA's MCP server. The JAR and matching Windows native artifact are bundled in
`tools\`.

## Local AI

Open **Local AI** in ARE and configure either:

- Ollama: `http://127.0.0.1:11434` with a model such as `qwen2.5:3b`
- OpenAI-compatible: a loopback endpoint such as `http://127.0.0.1:8000` with the model name exposed by that server

Settings are stored at `%USERPROFILE%\.are\local-ai.json`. Use a loopback endpoint for local-only operation.
