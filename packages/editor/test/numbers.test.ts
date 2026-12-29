import { describe, expect, it } from "vitest";
import { emptyNet } from "@pns/core";
import { parseNet, serializeNet } from "@pns/io";
import { numberIn } from "../src/NumInput";

describe("number fields", () => {
  it("take a number only when it is whole and in range", () => {
    const modulus = (text: string) => numberIn(text, { min: 2, integer: true });
    expect(["", " ", "-", "1", "2.5", "1e400", "x", "-3"].map(modulus)).toEqual(Array(8).fill(undefined));
    // While 12 is typed, 1 is not taken, nor turned into something else.
    expect(["12", "1e3", " 7 ", "2"].map(modulus)).toEqual([12, 1000, 7, 2]);
    expect(numberIn("0.05", { min: 0.05, max: 4 })).toBe(0.05);
    expect(numberIn("4.01", { min: 0.05, max: 4 })).toBeUndefined();
    expect(numberIn("-2.5", {})).toBe(-2.5);
  });

  it("whatever they take can be saved and opened again", () => {
    const net = emptyNet("modulo");
    net.modulus = numberIn("2", { min: 2, integer: true });
    net.places = [{ id: "p", name: "P", x: 0, y: 0, marking: "", capacity: numberIn("1", { min: 1, integer: true }) }];
    net.transitions = [{ id: "t", name: "T", x: 0, y: 0, sound: { note: "C4", duration: numberIn("0.05", { min: 0.05, max: 4 }) } }];
    net.faultTree = { nodes: [{ id: "g", name: "G", type: "kofn", x: 0, y: 0, k: numberIn("1", { min: 1, integer: true }) }], edges: [] };
    expect(JSON.parse(serializeNet(parseNet(serializeNet(net))))).toEqual(JSON.parse(serializeNet(net)));
    // Which is why they must not take these.
    for (const wrong of [{ modulus: 2.5 }, { modulus: 1 }, { places: [{ ...net.places[0], capacity: 1.5 }] }, { transitions: [{ ...net.transitions[0], sound: { note: "C4", duration: -1 } }] }])
      expect(() => parseNet(serializeNet({ ...net, ...wrong }))).toThrow();
  });
});
