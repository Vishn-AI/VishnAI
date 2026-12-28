import test from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";
import fs from "node:fs/promises";
import { startLocalVishnServer } from "../server.mjs";

test("local desktop persists objectives and founder conversation across restarts", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "vishn-desktop-"));
  const dataDir = path.join(root, "data");
  const appDir = path.join(root, "app");
  await fs.mkdir(appDir, { recursive: true });
  await fs.writeFile(path.join(appDir, "index.html"), "<!doctype html><title>Vishn</title>");
  let server = await startLocalVishnServer({ dataDir, appDir });
  const base = "http://127.0.0.1:" + server.port;
  try {
    const page = await fetch(base + "/");
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Vishn/);
    const created = await fetch(base + "/api/objectives", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Temporal verification", question: "Can evidence obligations reduce incorrect closures?", scope: "Synthetic benchmark only; record baselines and falsifiers." })
    });
    assert.equal(created.status, 201);
    const message = await fetch(base + "/api/conversation", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ message: "What are we researching?" })
    });
    assert.equal(message.status, 200);
    assert.match((await message.json()).assistant.content, /Temporal verification/);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  server = await startLocalVishnServer({ dataDir, appDir });
  try {
    const objectives = await (await fetch("http://127.0.0.1:" + server.port + "/api/objectives")).json();
    const conversation = await (await fetch("http://127.0.0.1:" + server.port + "/api/conversation")).json();
    assert.equal(objectives.objectives.length, 1);
    assert.equal(conversation.turns.length, 2);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
});
