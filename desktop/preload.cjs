const { contextBridge } = require("electron");
contextBridge.exposeInMainWorld("vishn", Object.freeze({ apiBase: "/api", version: "0.1.0" }));
