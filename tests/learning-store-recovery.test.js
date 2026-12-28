import test from "node:test";
import assert from "node:assert/strict";
import { LearningStore, MemoryBackend, inspectLearningEventChain } from "../engine/learning/store.js";

test("learning chain inspection returns a bounded integrity summary for a valid journal", () => {
  const backend = new MemoryBackend();
  const store = new LearningStore(backend);
  store.upsertTeacher({ id: "teacher-a", label: "Manual teacher", kind: "manual_intake" });
  store.updateScheduler({ ticks_run: 1 });
  const result = inspectLearningEventChain(backend.loadEvents());
  assert.equal(result.ok, true);
  assert.equal(result.verified_events, 2);
  assert.equal(result.total_events, 2);
  assert.equal(result.head_hash, store.state.last_hash);
});

test("learning chain inspection identifies the first broken record without exposing its payload", () => {
  const backend = new MemoryBackend();
  const store = new LearningStore(backend);
  store.upsertTeacher({ id: "teacher-a", label: "Manual teacher", kind: "manual_intake" });
  store.updateScheduler({ ticks_run: 1 });
  backend.rows[1].data.patch.ticks_run = 2;

  const result = inspectLearningEventChain(backend.loadEvents());
  assert.equal(result.ok, false);
  assert.equal(result.broken_at_seq, 2);
  assert.equal(result.verified_events, 1);
  assert.equal(result.total_events, 2);
  assert.equal(result.mismatch, "event_hash");
  assert.deepEqual(result.data_keys, ["patch"]);
  assert.equal(Object.hasOwn(result, "data"), false);
  assert.equal(Object.hasOwn(result, "payload"), false);
  assert.throws(() => new LearningStore(backend), /Learning event chain integrity failure at sequence 2/);
});

test("learning chain inspection distinguishes a broken previous-hash link", () => {
  const backend = new MemoryBackend();
  const store = new LearningStore(backend);
  store.upsertTeacher({ id: "teacher-a", label: "Manual teacher", kind: "manual_intake" });
  backend.rows[0].prev_hash = "f".repeat(64);

  const result = inspectLearningEventChain(backend.loadEvents());
  assert.equal(result.ok, false);
  assert.equal(result.mismatch, "previous_hash");
  assert.equal(result.broken_at_seq, 1);
});
