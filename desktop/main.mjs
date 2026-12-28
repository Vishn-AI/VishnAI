import { app, BrowserWindow, dialog } from "electron";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startLocalVishnServer } from "./server.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
let server;
let windowRef;

app.setName("Vishn");
app.whenReady().then(async () => {
  server = await startLocalVishnServer({ dataDir: app.getPath("userData") });
  windowRef = new BrowserWindow({
    width: 1440,
    height: 940,
    minWidth: 980,
    minHeight: 680,
    backgroundColor: "#f8f3e8",
    title: "Vishn",
    webPreferences: {
      preload: path.join(here, "preload.cjs"),
      additionalArguments: ["--vishn-port=" + server.port],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });
  await windowRef.loadFile(path.join(here, "index.html"), { query: { port: String(server.port) } });
  windowRef.on("closed", () => { windowRef = null; });
});

app.on("before-quit", () => { server?.close(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) app.whenReady().then(async () => {
    windowRef = new BrowserWindow({ width: 1440, height: 940, minWidth: 980, minHeight: 680, webPreferences: { preload: path.join(here, "preload.cjs"), additionalArguments: ["--vishn-port=" + server.port], contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await windowRef.loadFile(path.join(here, "index.html"), { query: { port: String(server.port) } });
  });
});

process.on("uncaughtException", error => {
  dialog.showErrorBox("Vishn desktop error", error?.stack || String(error));
});
