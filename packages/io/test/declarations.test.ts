// Duplicate and clashing declarations: an enumeration value listed twice, or a value that has the
// name of a constant, colour set or variable, makes a coloured model ambiguous. compile reports
// them as errors; the importers refuse files that repeat a value or a colour set.
import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { ColourSetDecl, Net, colourSetDomain, compile, declarationProblems, emptyNet } from "@pns/core";
import {
  checkDeclarations,
  exportCandl,
  exportPnml,
  exportSnoopy,
  importAndl,
  importPnml,
  importSnoopy,
  parseNet,
  serializeNet,
} from "@pns/io";
import { colouredNet } from "./fixtures";

const parser = new DOMParser({ onError: () => {} });

function withSets(sets: ColourSetDecl[], extra: Partial<Net["declarations"]> = {}): Net {
  const net = emptyNet("coloured", "decls");
  net.declarations = { colourSets: [{ name: "Dot", type: "dot" }, ...sets], variables: [], constants: [], ...extra };
  net.places = [{ id: "p", name: "p", x: 0, y: 0, marking: "", colourSet: sets[0]?.name ?? "Dot" }];
  return net;
}

const errors = (net: Net) => compile(net).problems.filter((p) => p.severity === "error").map((p) => p.message);

/** A net that slips past the exporters' own checks: the duplicate is put in after export. */
function duplicateEnumNet(): Net {
  const net = colouredNet();
  net.declarations.colourSets = net.declarations.colourSets.map((c) => (c.name === "Phil" ? { ...c, values: ["ph1", "ph2", "ph3", "ph2"] } : c));
  return net;
}

describe("enumeration colour sets", () => {
  it("reject a value listed twice", () => {
    const cs: ColourSetDecl = { name: "C", type: "enum", values: ["a", "b", "a"] };
    expect(() => colourSetDomain(cs, new Map())).toThrow('Colour set C contains a more than once');
    expect(errors(withSets([cs]))).toContain('Colour set C contains a more than once');
  });

  it("still accept the same value in two different sets (Konios Fig. 3.1 has W = {w} and BW = {b, w})", () => {
    const net = withSets([
      { name: "BW", type: "enum", values: ["b", "w"] },
      { name: "W", type: "enum", values: ["w"] },
    ]);
    expect(errors(net)).toEqual([]);
  });

  it("reject a value with the name of a constant, colour set or variable", () => {
    const net = withSets(
      [
        { name: "C", type: "enum", values: ["red", "k", "C2", "x"] },
        { name: "C2", type: "enum", values: ["z"] },
      ],
      { constants: [{ name: "k", value: "1" }], variables: [{ name: "x", colourSet: "C2" }] },
    );
    expect(declarationProblems(net).map((p) => p.message)).toEqual([
      "Colour set C: the value k has the name of a constant",
      "Colour set C: the value C2 has the name of a colour set",
      "Colour set C: the value x has the name of a variable",
    ]);
    expect(errors(net)).toEqual(expect.arrayContaining(["Colour set C: the value k has the name of a constant"]));
  });

  it("report constants and variables declared twice", () => {
    const net = withSets([{ name: "C", type: "enum", values: ["a"] }], {
      constants: [
        { name: "k", value: "1" },
        { name: "k", value: "2" },
        { name: "k", value: "3" },
      ],
      variables: [
        { name: "v", colourSet: "C" },
        { name: "v", colourSet: "C" },
      ],
    });
    const msgs = declarationProblems(net).map((p) => p.message);
    expect(msgs).toEqual(["Constant k is declared twice", "Variable v is declared twice"]);
  });

  it("string colour sets keep rejecting duplicates as before", () => {
    expect(errors(withSets([{ name: "S", type: "string", values: ["x", "x"] }]))).toContain('Colour set S contains x more than once');
  });

  it("an unfolded union of two enumerations that share a value is an error, as before", () => {
    const net = withSets([
      { name: "A", type: "enum", values: ["a", "b"] },
      { name: "B", type: "enum", values: ["b", "c"] },
      { name: "U", type: "union", components: ["A", "B"] },
    ]);
    expect(errors(net)).toContain('Colour set U contains b more than once');
  });

  it("checks nothing in uncoloured nets beyond duplicate constants", () => {
    const net = emptyNet("pt");
    net.declarations.constants = [
      { name: "k", value: "1" },
      { name: "k", value: "1" },
    ];
    expect(declarationProblems(net).map((p) => p.message)).toEqual(["Constant k is declared twice"]);
  });
});

describe("importers refuse repeated declarations", () => {
  it("checkDeclarations names the set and the value", () => {
    expect(() => checkDeclarations(duplicateEnumNet())).toThrow('The colour set "Phil" lists the value "ph2" more than once.');
    const twice = colouredNet();
    twice.declarations.colourSets.push({ name: "Small", type: "int", min: 0, max: 1 });
    expect(() => checkDeclarations(twice)).toThrow('The colour set "Small" is declared more than once.');
    expect(() => checkDeclarations(colouredNet())).not.toThrow();
  });

  it("native files", () => {
    const text = serializeNet(duplicateEnumNet());
    expect(() => parseNet(text)).toThrow(/lists the value "ph2" more than once/);
    expect(() => parseNet(serializeNet(colouredNet()))).not.toThrow();
  });

  it("Snoopy files", () => {
    const good = exportSnoopy(colouredNet());
    // The Phil set is written as "ph1,ph2,ph3"; repeat a value in the file.
    expect(good).toContain("ph1,ph2,ph3");
    const bad = good.replace("ph1,ph2,ph3", "ph1,ph2,ph3,ph2");
    expect(() => importSnoopy(bad, parser)).toThrow(/lists the value "ph2" more than once/);
    expect(() => importSnoopy(good, parser)).not.toThrow();
  });

  it("CANDL files", () => {
    const good = exportCandl(colouredNet());
    const bad = good.replace(/(Phil\s*=\s*\{?\s*)ph1/, "$1ph2, ph1");
    expect(bad).not.toBe(good);
    expect(() => importAndl(bad)).toThrow(/ANDL: The colour set "Phil" lists the value "ph2" more than once/);
    expect(() => importAndl(good)).not.toThrow();
  });

  it("PNML symmetric nets", () => {
    // A net the symmetric-net grammar expresses completely, so other tools' files read the same.
    const sym = withSets([{ name: "Phil", type: "enum", values: ["ph1", "ph2", "ph3"] }], { variables: [{ name: "x", colourSet: "Phil" }] });
    sym.places[0].marking = "all(Phil)";
    sym.places.push({ id: "q", name: "q", x: 0, y: 100, marking: "", colourSet: "Phil" });
    sym.transitions = [{ id: "t", name: "t", x: 100, y: 50 }];
    sym.arcs = [
      { id: "a1", source: "p", target: "t", kind: "normal", inscription: "x" },
      { id: "a2", source: "t", target: "q", kind: "normal", inscription: "x" },
    ];
    const good = exportPnml(sym);
    const m = /<feconstant id="([^"]+)" name="ph2"\/>/.exec(good);
    expect(m).toBeTruthy();
    // Standard symmetric-net declarations (read by other tools) ...
    const bad = good.replace(m![0], `${m![0]}<feconstant id="${m![1]}_again" name="ph2"/>`);
    // ... and Donwinne's own tool-specific copy, which takes precedence when present.
    const badTool = good.replace("<value>ph2</value>", "<value>ph2</value><value>ph2</value>");
    expect(badTool).not.toBe(good);
    const noTool = (x: string) => x.replace(/<toolspecific tool="Donwinne"[\s\S]*?<\/toolspecific>/, "");
    // In PNML the ids tell constants apart, so two may have one name: they are named by their ids here.
    const valuesOfPhil = (x: string) => importPnml(x, parser).declarations.colourSets.find((c) => c.name === "Phil")?.values;
    expect(valuesOfPhil(noTool(bad))).toEqual(["ph1", m![1], `${m![1]}_again`, "ph3"]);
    expect(() => importPnml(badTool, parser)).toThrow(/lists the value "ph2" more than once/);
    expect(valuesOfPhil(noTool(good))).toEqual(["ph1", "ph2", "ph3"]);
    expect(() => importPnml(good, parser)).not.toThrow();
  });
});
