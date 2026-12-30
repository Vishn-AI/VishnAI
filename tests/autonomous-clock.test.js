import test from "node:test";
import assert from "node:assert/strict";
import {
  AUTONOMOUS_TICK_INTERVAL_MS,
  scheduleNextAutonomousTick
} from "../engine/learning/autonomous-clock.js";

test("persistent scheduler sets the next bounded learning tick five minutes ahead", async () => {
  let stored = null;
  const storage = { async setAlarm(value) { stored = value; } };
  const now = 1_800_000_000_000;
  const result = await scheduleNextAutonomousTick(storage, now);
  assert.equal(result, now + AUTONOMOUS_TICK_INTERVAL_MS);
  assert.equal(stored, result);
  assert.equal(AUTONOMOUS_TICK_INTERVAL_MS, 300_000);
});

test("persistent scheduler rejects missing Durable Object alarm storage", async () => {
  await assert.rejects(
    () => scheduleNextAutonomousTick({}, 1_800_000_000_000),
    /setAlarm/
  );
});

test("persistent scheduler rejects invalid timestamps", async () => {
  await assert.rejects(
    () => scheduleNextAutonomousTick({ setAlarm() {} }, NaN),
    /timestamp/
  );
});
