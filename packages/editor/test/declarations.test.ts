// What the forms of the properties panel write into the model.
import { describe, expect, it } from "vitest";
import { hasInscription } from "@pns/core";
import { freeName, readStrings, writeStrings } from "../src/PropertiesPanel";

describe("the values of a string colour set", () => {
  it("stay as they are when the list is shown and read again", () => {
    for (const values of [["in", "out"], ["hello world", "x"], ["a, b", "c"], ['say "hi"', " padded ", "back\\slash"], ['"', ",", "é ü"], []])
      expect(readStrings(writeStrings(values))).toEqual(values);
  });

  it("can be typed one letter after the other", () => {
    const typed = 'in tray, "a, b",  out';
    for (let i = 0; i <= typed.length; i++) expect(readStrings(typed.slice(0, i)).every((v) => v !== "")).toBe(true);
    expect(readStrings(typed)).toEqual(["in tray", "a, b", "out"]);
    expect(readStrings('"open, x')).toEqual(['"open', "x"]);
    expect(readStrings('"a" b, c')).toEqual(['"a" b', "c"]);
  });
});

describe("a new declaration", () => {
  it("gets a name that is free", () => {
    const names = (...xs: string[]) => xs.map((name) => ({ name }));
    expect(freeName("Obs", 0, [])).toBe("Obs0");
    // After the first of three was removed, a second "Obs2" used to be added.
    expect(freeName("Obs", 2, names("Obs1", "Obs2"))).toBe("Obs3");
  });
});

describe("the arcs that have an inscription", () => {
  it("are all but reset and modifier arcs, and those in coloured nets", () => {
    expect(hasInscription("reset", "xpt")).toBe(false);
    expect(hasInscription("modifier", "stochastic")).toBe(false);
    expect(hasInscription("inhibitor", "xpt")).toBe(true);
    expect(hasInscription("reset", "coloured")).toBe(true);
    expect(hasInscription("normal", "freestyle")).toBe(false);
  });
});
