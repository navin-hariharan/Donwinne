// The axes of the plots.
import { describe, expect, it } from "vitest";
import { niceTicks, yAxis } from "../src/Plot";

const curve = (...values: number[]) => [{ name: "s", values }];
const within = (a: { y0: number; y1: number; ticks: number[] }) => a.ticks.every((v) => v >= a.y0 && v <= a.y1 * (1 + 1e-9));

describe("a linear axis", () => {
  it("has round ticks", () => {
    expect(niceTicks(0, 100)).toEqual([0, 20, 40, 60, 80, 100]);
    expect(niceTicks(-3, 7)).toEqual([-2, 0, 2, 4, 6]);
    expect(niceTicks(0.1, 0.42).map((v) => v.toFixed(2))).toEqual(["0.10", "0.20", "0.30", "0.40"]);
  });

  it("ends for numbers so large that a step does not change them", () => {
    expect(niceTicks(1e17, 1e17 + 16).length).toBeLessThanOrEqual(6);
    expect(niceTicks(0, 5e-324)).toEqual([0]);
    expect(niceTicks(-1e308, 1.7e308)).toEqual([-1e308]);
    expect(niceTicks(3, 3)).toEqual([3]);
    const a = yAxis(curve(1e17, 1e17 + 16, 1e17 + 32), false);
    expect(new Set(a.ticks).size).toBe(a.ticks.length);
    expect(within(a)).toBe(true);
  });

  it("starts at zero unless the values are far from it", () => {
    expect(yAxis(curve(1, 100), false).y0).toBe(0);
    expect(yAxis(curve(90, 100), false).y0).toBe(90);
    expect(yAxis(curve(5, 5, 5), false)).toMatchObject({ y0: 0, y1: 5.25 });
    expect(yAxis([], false)).toMatchObject({ y0: 0 });
    expect(yAxis(curve(NaN, 2, Infinity), false).y1).toBeCloseTo(2.1, 12);
  });
});

describe("a logarithmic axis", () => {
  it("has ticks", () => {
    expect(yAxis(curve(0.3, 700), true)).toEqual({ y0: 0.1, y1: 1000, ticks: [0.1, 1, 10, 100, 1000] });
    expect(yAxis(curve(120, 450), true)).toEqual({ y0: 100, y1: 1000, ticks: [100, 200, 500, 1000] });
    expect(yAxis(curve(1, 1e18), true).ticks).toEqual([1e6, 1e8, 1e10, 1e12, 1e14, 1e16, 1e18]);
  });

  it("does not make room for zeros and rounding noise", () => {
    // Zero used to stretch the axis to 1e-12.
    expect(yAxis(curve(0, 10, 1000), true)).toMatchObject({ y0: 10, y1: 1000 });
    expect(yAxis(curve(1e-200, 10, 1000), true)).toMatchObject({ y0: 1e-9, y1: 1000 });
    expect(yAxis(curve(-5, 0), true)).toMatchObject({ y0: 1, y1: 10 });
    expect(yAxis(curve(5e-324), true).y0).toBeGreaterThan(0);
    expect(yAxis(curve(1.7e308), true).y1).toBeLessThan(Infinity);
  });
});
