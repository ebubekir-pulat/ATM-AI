import { describe, expect, it } from "vitest";
import { formatLocalDateTime, localMidnight, localStamp } from "../../src/server/time";

const KNOWN_MS = 1763200000000;

describe("localStamp", () => {
  it("keeps the timestamp it was given", () => {
    expect(localStamp(KNOWN_MS).timestampMs).toBe(KNOWN_MS);
  });

  it("produces a zero-padded local date and 24-hour time", () => {
    const stamp = localStamp(KNOWN_MS);
    expect(stamp.localDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(stamp.localTime).toMatch(/^\d{2}:\d{2}:\d{2}$/);
  });

  it("defaults to now", () => {
    const before = Date.now();
    expect(localStamp().timestampMs).toBeGreaterThanOrEqual(before);
  });

  it("formats date and time together", () => {
    const stamp = localStamp(KNOWN_MS);
    expect(formatLocalDateTime(KNOWN_MS)).toBe(`${stamp.localDate} ${stamp.localTime}`);
  });
});

describe("localMidnight", () => {
  it("returns the epoch ms of the local midnight containing the timestamp", () => {
    const midnight = localMidnight(KNOWN_MS);
    expect(midnight).toBeLessThanOrEqual(KNOWN_MS);
    expect(midnight).toBeGreaterThan(KNOWN_MS - 24 * 60 * 60 * 1000);
    const dayStart = new Date(midnight);
    expect(dayStart.getHours()).toBe(0);
    expect(dayStart.getMinutes()).toBe(0);
    expect(dayStart.getSeconds()).toBe(0);
    expect(dayStart.getMilliseconds()).toBe(0);
  });

  it("returns the same midnight for any time later in that local day", () => {
    const midnight = localMidnight(KNOWN_MS);
    expect(localMidnight(midnight + 86_400_000 - 1)).toBe(midnight);
  });
});
