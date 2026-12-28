# Vishn Desktop — private local workspace

This application runs as a Windows desktop window on the founder's own device. It is not part of the Vishn public website and does not require a Cloudflare Worker, hosted database, or external model provider to open. The local API binds only to 127.0.0.1.

## Requirements

- Windows 10/11, 64-bit
- Node.js 20 or newer
- npm

## Run from source

From the repository root:

```powershell
cd desktop
npm install
npm start
```

## Build a Windows installer

```powershell
cd desktop
npm install
npm run dist:win
```

The installer is written to `desktop/release/`.

## Local data and privacy

Vishn starts a loopback-only HTTP server bound to `127.0.0.1` on an ephemeral port. The Electron renderer has context isolation enabled and no Node integration. The local workspace is stored under Electron's per-user application data directory, in `vishn-workspace.json` and the `learning/` event journal. The application does not upload these records.

## Current capability boundary

The desktop shell, local API, persistent conversation history, research-objective records, text/Markdown/CSV/JSON/LOG import, and learning-journal diagnostics are local. The conversation uses the existing bounded, evidence-grounded native founder dialogue module. It is not yet a general-purpose trained language model, autonomous arbitrary research agent, or remote execution system. Research objectives are saved, not falsely marked as executed. The learning event journal is checked on startup; integrity failures leave it in read-only recovery state.

No cloud credentials or admin token are required to launch the desktop workspace.
