// Help > Edition in the editor: Production keeps the Petri net, time-and-rates and ambient classes, Experimental
// offers everything. Models of any class still open in either edition; in Production, those of hidden
// classes are read-only.
import { beforeEach, describe, expect, it } from "vitest";
import { emptyNet } from "@pns/core";
import { addPlace, loadNet, newNet, readOnly, setEdition, setNetClass, startSimulation, undo, updateNet, useStore } from "../src/store";
import * as io from "@pns/io";
import { cmdNew } from "../src/fileOps";
import { EXAMPLES, exampleClass } from "../src/examples";
import { classInEdition } from "../src/edition";

beforeEach(() => {
  useStore.setState({ edition: "production", dirty: false });
  newNet("pt");
});

describe("editions", () => {
  it("starts in Production in a regular build", () => {
    expect(useStore.getState().edition).toBe("production");
  });

  it("Production refuses to create or switch to a class of the Experimental edition", () => {
    cmdNew("faultTree");
    expect(useStore.getState().net.netClass).toBe("pt");
    expect(useStore.getState().toast?.text).toMatch(/Experimental edition/);
    loadNet(emptyNet("coloured"), null);
    setNetClass("colouredStochastic");
    expect(useStore.getState().net.netClass).toBe("coloured");
    setNetClass("apn"); // ambient nets are in Production
    expect(useStore.getState().net.netClass).toBe("apn");
    loadNet(emptyNet("coloured"), null);
    setNetClass("stochastic");
    expect(useStore.getState().net.netClass).toBe("stochastic");
  });

  it("Experimental offers every class", () => {
    setEdition("experimental");
    cmdNew("faultTree");
    expect(useStore.getState().net.netClass).toBe("faultTree");
    loadNet(emptyNet("coloured"), null);
    setNetClass("apn");
    expect(useStore.getState().net.netClass).toBe("apn");
  });

  it("keeps a model of a hidden class open when switching to Production", () => {
    setEdition("experimental");
    cmdNew("music");
    setEdition("production");
    expect(useStore.getState().net.netClass).toBe("music");
    expect(useStore.getState().toast?.text).toMatch(/Production edition. This Music net model is read-only here/);
  });

  it("opens a model of a hidden class read-only in Production, until switching to Experimental", () => {
    setEdition("experimental");
    cmdNew("faultTree");
    setEdition("production");
    loadNet({ ...emptyNet("music"), name: "tune" }, "tune.pns.json");
    const before = useStore.getState().net;
    expect(readOnly()).toBe(true);
    addPlace(10, 10);
    updateNet({ name: "changed" });
    setNetClass("pt");
    undo();
    expect(useStore.getState().net).toBe(before);
    expect(useStore.getState().dirty).toBe(false);
    expect(useStore.getState().toast?.text).toMatch(/read-only/);
    startSimulation();
    expect(useStore.getState().mode).toBe("edit");
    // Viewing and exporting still work.
    expect(io.serializeNet(useStore.getState().net)).toContain("tune");
    setEdition("experimental");
    expect(readOnly()).toBe(false);
    updateNet({ name: "changed" });
    expect(useStore.getState().net.name).toBe("changed");
  });

  it("does not lock models of the Production classes", () => {
    loadNet(emptyNet("stochastic"), null);
    expect(readOnly()).toBe(false);
    addPlace(10, 10);
    expect(useStore.getState().net.places).toHaveLength(1);
  });

  it("Production lists only examples of its classes, without building the others", () => {
    const shown = EXAMPLES.filter((ex) => classInEdition(exampleClass(ex), "production"));
    expect(shown.length).toBeGreaterThan(3);
    expect(shown.every((ex) => classInEdition(ex.net.netClass, "production"))).toBe(true);
    expect(EXAMPLES.filter((ex) => !classInEdition(exampleClass(ex), "production")).map((ex) => exampleClass(ex))).toEqual(expect.arrayContaining(["faultTree", "music"]));
  });
});
