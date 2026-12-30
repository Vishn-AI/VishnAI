/**
 * Persistent Durable Object alarm cadence for the native learning runtime.
 * Alarms keep the research loop alive between ordinary Worker invocations.
 */
export const AUTONOMOUS_TICK_INTERVAL_MS = 5 * 60 * 1000;

export async function scheduleNextAutonomousTick(storage, now = Date.now()) {
  if (!storage || typeof storage.setAlarm !== "function") {
    throw new TypeError("Durable Object storage with setAlarm() is required.");
  }
  if (!Number.isFinite(now) || now < 0) {
    throw new TypeError("Alarm scheduling time must be a non-negative timestamp.");
  }
  const scheduledAt = Math.trunc(now) + AUTONOMOUS_TICK_INTERVAL_MS;
  await storage.setAlarm(scheduledAt);
  return scheduledAt;
}
