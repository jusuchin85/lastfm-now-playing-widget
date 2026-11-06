import { describe, expect, it } from "vitest";
import { FakeClock, FIXED_TIME } from "../helpers/fake-clock.js";

describe("FakeClock", () => {
  it("starts at the fixed fixture timestamp and advances only explicitly", () => {
    const clock = new FakeClock();
    expect(clock.now()).toBe(Date.parse(FIXED_TIME));
    clock.advance(30_000);
    expect(clock.now()).toBe(Date.parse(FIXED_TIME) + 30_000);
    clock.advance(0);
    expect(clock.now()).toBe(Date.parse(FIXED_TIME) + 30_000);
  });

  it("supports an explicit numeric timestamp", () => {
    expect(new FakeClock(0).now()).toBe(0);
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER])(
    "rejects invalid advancement %s without moving time",
    (milliseconds) => {
      const clock = new FakeClock();
      expect(() => clock.advance(milliseconds)).toThrow(RangeError);
      expect(clock.now()).toBe(Date.parse(FIXED_TIME));
    },
  );

  it.each(["not-a-date", NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER])(
    "rejects an invalid initial timestamp %s",
    (value) => {
      expect(() => new FakeClock(value)).toThrow(RangeError);
    },
  );
});
