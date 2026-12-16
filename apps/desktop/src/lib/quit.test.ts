import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushThenQuit } from "./quit";

describe("flushThenQuit", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("quits only after pending notes are written", async () => {
    const order: string[] = [];
    const flush = () => new Promise<void>((r) => setTimeout(() => (order.push("flushed"), r()), 300));
    const done = flushThenQuit(flush, () => void order.push("quit"));
    await vi.advanceTimersByTimeAsync(299);
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(order).toEqual(["flushed", "quit"]);
  });

  it("quits anyway when the write hangs or fails", async () => {
    const quit = vi.fn();
    const hanging = flushThenQuit(() => new Promise<void>(() => undefined), quit, 2000);
    await vi.advanceTimersByTimeAsync(1999);
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await hanging;
    expect(quit).toHaveBeenCalledTimes(1);
    await flushThenQuit(() => Promise.reject(new Error("x")), quit);
    expect(quit).toHaveBeenCalledTimes(2);
  });
});
