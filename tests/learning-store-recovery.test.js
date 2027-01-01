import test from "node:test";
import assert from "node:assert/strict";
import { LearningStore, MemoryBackend, inspectLearningEventChain, rebuildLearningEventChain } from "../engine/learning/store.js";

class JsonRoundTripBackend extends MemoryBackend {
  appendEvent(event) {
    this.rows.push(JSON.parse(JSON.stringify(event)));
  }
}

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

test("recovery rebuilds a verified copy without mutating the preserved source journal", () => {
  const backend = new MemoryBackend();
  const store = new LearningStore(backend);
  store.upsertTeacher({ id: "teacher-a", label: "Manual teacher", kind: "manual_intake" });
  store.updateScheduler({ ticks_run: 1 });
  store.recordMemory("episodic", { note: "preserved payload" });

  const original = backend.loadEvents();
  original[1].hash = "f".repeat(64);
  const originalSnapshot = structuredClone(original);
  const recovered = rebuildLearningEventChain(original);

  assert.equal(recovered.integrity.ok, true);
  assert.equal(recovered.integrity.verified_events, original.length);
  assert.equal(recovered.first_changed_seq, 2);
  assert.equal(recovered.events[0].hash, original[0].hash);
  assert.notEqual(recovered.events[1].hash, original[1].hash);
  assert.deepEqual(recovered.events.map(event => event.data), original.map(event => event.data));
  assert.deepEqual(original, originalSnapshot);
  assert.equal(inspectLearningEventChain(recovered.events).ok, true);
  assert.throws(() => rebuildLearningEventChain([{ ...original[0], seq: 2 }]), /sequence gap/);
});

test("events remain verifiable after JSON persistence drops undefined object fields", () => {
  const backend = new JsonRoundTripBackend();
  const store = new LearningStore(backend);
  store.append("MEMORY_RECORDED", {
    kind: "semantic",
    entry: { known: "value", optional: undefined, nested: { keep: 1, omit: undefined } }
  });

  const persisted = backend.loadEvents()[0];
  assert.deepEqual(persisted.data, {
    kind: "semantic",
    entry: { known: "value", nested: { keep: 1 } }
  });
  assert.equal(inspectLearningEventChain(backend.loadEvents()).ok, true);
  assert.equal(new LearningStore(backend).state.event_count, 1);
});
