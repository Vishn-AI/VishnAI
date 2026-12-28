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

Vishn starts a loopback-only HTTP server bound to `127.0.0.1` on an ephemeral port. The Electron renderer has context isolation enabled and no Node integration. The local workspace is stored under Electron's per-user application data directory, in `vishn-workspace.json` and the `learning/` event journal. Conversation, objectives, imported documents, research records, and learning events are stored locally. Scheduled literature discovery contacts Crossref over HTTPS; no workspace records are uploaded by that lookup.

## Current capability boundary

The desktop includes a local persistent workspace, objective records, document import, and learning-journal integrity checks. It now starts a bounded native training scheduler automatically while the app is open: an initial cycle is scheduled shortly after launch, then cycles run every 15 minutes. This curriculum improves a registered synthetic program-induction policy only. It is not general-language-model training and does not establish parity with Claude or other frontier models.

A separate literature-discovery cycle starts shortly after launch and repeats hourly while the app is open. It searches Crossref for bibliographic metadata based on declared capability gaps and open research objectives. Retrieved records are labelled `retrieved_unverified`; this is not full-text reading, claim verification, or completed scientific research. The research view exposes recent cycles and a manual bounded-cycle control. The learning view exposes scheduler state, skill version, a bounded-cycle control, and pause/resume.

The desktop does not yet provide a frontier-grade general reasoning backend, autonomous code modification, always-on operation while the device is off, connected VIDH customer-system monitoring, or end-to-end sales execution. External actions remain outside this release. No cloud credentials or admin token are required to launch the local workspace; literature discovery needs an internet connection.
