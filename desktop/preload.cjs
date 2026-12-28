const { contextBridge } = require("electron");
const portArg = process.argv.find(value => value.startsWith("--vishn-port="));
const port = portArg ? portArg.slice("--vishn-port=".length) : "";
const apiBase = /^\d+$/.test(port) ? `http://127.0.0.1:${port}/api` : "";
contextBridge.exposeInMainWorld("vishn", Object.freeze({ apiBase, version: "0.1.0" }));
