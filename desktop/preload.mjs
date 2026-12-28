import { contextBridge } from "electron";
import { URLSearchParams } from "node:url";

const params = new URLSearchParams(globalThis.location?.search || "");
const port = params.get("port");
const apiBase = port && /^\d+$/.test(port) ? `http://127.0.0.1:${port}/api` : "";

contextBridge.exposeInMainWorld("vishn", Object.freeze({
  apiBase,
  version: "0.1.0"
}));
