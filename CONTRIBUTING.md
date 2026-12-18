# Contributing to ARE

ARE is a desktop-first workbench built around the REA reverse-engineering
engine. Keep product code under `apps/`, `packages/`, and `schemas/`. Keep
third-party REA source isolated under `vendor/rea`.

## Development

```powershell
.\run-dev.cmd
```

The launcher uses the pinned Node.js runtime from `.tools`.

## Validation

```powershell
corepack npm run check
corepack npm run build
```

Run the relevant checks before submitting changes. Keep generated output,
dependencies, local runtime tools, and case bundles out of commits.
