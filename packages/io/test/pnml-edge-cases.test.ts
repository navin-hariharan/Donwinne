// PNML files of other tools, with everything they write differently, and what other tools see of
// the files written here: they know nothing of the blocks that hold the rest of a net.
import { describe, expect, it } from "vitest";
import { DOMParser, XMLSerializer } from "@xmldom/xmldom";
import { ColourSetDecl, Net, NetClass, compile, emptyNet } from "@pns/core";
import { exportPnml } from "../src/pnml-export";
import { importPnml, importPnmlWithWarnings } from "../src/pnml-import";
import { parseNet, serializeNet } from "../src/native";
import { lts, randomNet } from "./behaviour";

const parser = () => new DOMParser({ onError: () => {} }) as never;
const TYPES = "http://www.pnml.org/version-2009/grammar/";

/** A file with one page. */
const file = (nodes: string, { type = "ptnet", declarations = "", beside = "" } = {}) =>
  `<pnml xmlns="${TYPES}pnml">${beside}<net id="n1" type="${type.includes(":") ? type : TYPES + type}">
    ${declarations && `<declaration><structure><declarations>${declarations}</declarations></structure></declaration>`}
    <page id="g1">${nodes}</page></net></pnml>`;
const at = `<graphics><position x="0" y="0"/></graphics>`;
const place = (id: string, labels = "", attributes = "") => `<place id="${id}" ${attributes}><name><text>${id}</text></name>${at}${labels}</place>`;
const transition = (id: string, labels = "", attributes = "") => `<transition id="${id}" ${attributes}><name><text>${id}</text></name>${at}${labels}</transition>`;
const arc = (id: string, source: string, target: string, labels = "", attributes = "") => `<arc id="${id}" source="${source}" target="${target}" ${attributes}>${labels}</arc>`;
const label = (tag: string, structure: string, words = "") => `<${tag}>${words && `<text>${words}</text>`}<structure>${structure}</structure></${tag}>`;
const typed = (sort: string) => label("type", `<usersort declaration="${sort}"/>`);

/** Terms. */
const sub = (...terms: string[]) => terms.map((t) => `<subterm>${t}</subterm>`).join("");
const number = (n: number) => `<numberconstant value="${n}"><positive/></numberconstant>`;
const tokens = (n: number, colour: string) => `<numberof>${sub(number(n), colour)}</numberof>`;
const variable = (id: string) => `<variable refvariable="${id}"/>`;
const colour = (id: string) => `<useroperator declaration="${id}"/>`;
const enumeration = (id: string, constants: Record<string, string>, tag = "cyclicenumeration") =>
  `<namedsort id="${id}" name="${id}"><${tag}>${Object.entries(constants).map(([c, name]) => `<feconstant id="${c}" name="${name}"/>`).join("")}</${tag}></namedsort>`;
const variables = (sort: string, ...ids: string[]) => ids.map((id) => `<variabledecl id="${id}" name="${id}"><usersort declaration="${sort}"/></variabledecl>`).join("");

const ABC = enumeration("S", { a: "a", b: "b", c: "c" });

function read(xml: string): { net: Net; warnings: string[] } {
  const result = importPnmlWithWarnings(xml, parser());
  // Whatever is read can be saved and opened again.
  expect(parseNet(serializeNet(result.net))).toEqual(result.net);
  return result;
}

const problems = (net: Net) => compile(net).problems.filter((p) => p.severity === "error").map((p) => p.message);

describe("PNML files of other tools", () => {
  it("what is written for programs counts, not what is written for people", () => {
    const { net, warnings } = read(
      file(
        place("p", typed("S") + label("hlinitialMarking", tokens(3, colour("b")), "whatever")) +
          transition("t", label("condition", `<inequality>${sub(variable("x"), colour("a"))}</inequality>`, "[x != a]")) +
          arc("f", "p", "t", label("hlinscription", tokens(2, variable("x")), "2'x")),
        { type: "symmetricnet", declarations: ABC + variables("S", "x") },
      ),
    );
    expect(warnings).toEqual([]);
    expect(net.places[0].marking).toBe("3`b");
    expect(net.transitions[0].guard).toBe("x <> a");
    expect(net.arcs[0].inscription).toBe("2`x");
    expect(problems(net)).toEqual([]);
  });

  it("a net with colours is a coloured net, whatever its type says", () => {
    const { net } = read(file(place("p", typed("S") + label("hlinitialMarking", tokens(1, colour("a")))), { declarations: ABC }));
    expect(net.netClass).toBe("coloured");
    expect(net.places[0]).toMatchObject({ colourSet: "S", marking: "1`a" });
    // One that only knows black tokens is a place/transition net.
    const black = read(file(place("p", "<initialMarking><text>2</text></initialMarking>"), { declarations: `<namedsort id="dot" name="dot"><dot/></namedsort>` }));
    expect(black.net.netClass).toBe("pt");
    expect(black.net.places[0].marking).toBe("2");
  });

  it("constants with one name are told apart by their ids", () => {
    const { net, warnings } = read(
      file(place("p", typed("S") + label("hlinitialMarking", `<add>${sub(tokens(1, colour("one")), tokens(2, colour("two")))}</add>`)), {
        type: "symmetricnet",
        declarations: enumeration("S", { one: "S", two: "S" }),
      }),
    );
    expect(net.declarations.colourSets.find((c) => c.name === "S")?.values).toEqual(["one", "two"]);
    expect(net.places[0].marking).toBe("1`one ++ 2`two");
    expect(problems(net)).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it("names that mean nothing here, or two things, are changed", () => {
    const { net, warnings } = read(
      file(place("p", typed("S") + label("hlinitialMarking", tokens(1, colour("c1")))), { type: "symmetricnet", declarations: `<namedsort id="S" name="my set"><cyclicenumeration><feconstant id="c1" name="1st one"/><feconstant id="c2" name="b"/></cyclicenumeration></namedsort>${variables("S", "b")}` }),
    );
    expect(problems(net)).toEqual([]);
    expect(warnings.join()).toContain("some were changed");
    expect(new Set([...net.declarations.colourSets.flatMap((c) => [c.name, ...(c.values ?? [])]), ...net.declarations.variables.map((v) => v.name)]).size).toBe(4);
  });

  describe("terms", () => {
    const declarations =
      ABC +
      `<namedsort id="N" name="N"><finiteintrange start="1" end="4"/></namedsort>` +
      `<namedsort id="SN" name="SN"><productsort><usersort declaration="S"/><usersort declaration="N"/></productsort></namedsort>` +
      variables("S", "x", "y") +
      variables("N", "n", "m");
    const inscription = (sort: string, term: string) => {
      const { net, warnings } = read(file(place("p", typed(sort)) + transition("t") + arc("f", "t", "p", label("hlinscription", term)), { type: "symmetricnet", declarations }));
      expect(warnings).toEqual([]);
      expect(problems(net)).toEqual([]);
      return net.arcs[0].inscription;
    };
    const guard = (term: string) => {
      const { net, warnings } = read(file(place("p", typed("SN")) + transition("t", label("condition", term)) + arc("f", "p", "t", label("hlinscription", tokens(1, `<tuple>${sub(variable("x"), variable("n"))}</tuple>`))), { type: "symmetricnet", declarations: declarations + `<partition id="half" name="half"><usersort declaration="S"/><partitionelement id="low" name="low"><useroperator declaration="a"/></partitionelement><partitionelement id="high" name="high"><useroperator declaration="b"/><useroperator declaration="c"/></partitionelement></partition>` }));
      expect(warnings).toEqual([]);
      return net.transitions[0].guard;
    };
    const range = (v: number) => `<finiteintrangeconstant value="${v}"><finiteintrange start="1" end="4"/></finiteintrangeconstant>`;

    it.each([
      ["S", tokens(2, `<all><usersort declaration="S"/></all>`), "2`all(S)"],
      ["S", `<all><usersort declaration="S"/></all>`, "1`all(S)"],
      ["S", variable("x"), "1`x"],
      ["S", tokens(1, `<successor>${sub(variable("x"))}</successor>`), "1`succ(x)"],
      ["S", tokens(1, `<predecessor>${sub(`<successor>${sub(variable("x"))}</successor>`)}</predecessor>`), "1`pred(succ(x))"],
      ["N", tokens(1, range(3)), "1`3"],
      ["SN", tokens(1, `<tuple>${sub(variable("x"), variable("n"))}</tuple>`), "1`(x, n)"],
      ["S", `<add>${sub(tokens(1, variable("x")), tokens(2, variable("y")), tokens(3, colour("c")))}</add>`, "1`x ++ 2`y ++ 3`c"],
      ["S", `<scalarproduct>${sub(number(2), tokens(3, variable("x")))}</scalarproduct>`, "6`x"],
      // Some files have a <subterm> too much.
      ["S", `<subterm><numberof><subterm><subterm>${number(1)}</subterm></subterm><subterm>${variable("x")}</subterm></numberof></subterm>`, "1`x"],
      ["S", `<numberof>${sub(variable("x"))}</numberof>`, "1`x"],
    ])("an inscription over %s: %#", (sort, term, expected) => {
      expect(inscription(sort, term)).toBe(expected);
    });

    it("differences leave out the colours that are taken away", () => {
      const all = `<all><usersort declaration="S"/></all>`;
      const words = inscription("S", `<subtract>${sub(all, tokens(1, variable("x")))}</subtract>`);
      const net = read(
        file(place("q", typed("S") + label("hlinitialMarking", tokens(1, colour("b")))) + place("p", typed("S")) + transition("t") + arc("f", "q", "t", label("hlinscription", variable("x"))) + arc("g", "t", "p", label("hlinscription", `<subtract>${sub(all, tokens(1, variable("x")))}</subtract>`)), { type: "symmetricnet", declarations }),
      ).net;
      expect(words).not.toBe("");
      expect(lts(net).states).toEqual(["p=a++c", "q=b"]);
    });

    it.each([
      [`<and>${sub(`<equality>${sub(variable("x"), colour("a"))}</equality>`, `<lessthan>${sub(variable("n"), range(3))}</lessthan>`, `<greaterthanorequal>${sub(variable("n"), range(2))}</greaterthanorequal>`)}</and>`, "x = a & n < 3 & n >= 2"],
      [`<or>${sub(`<equality>${sub(variable("x"), colour("a"))}</equality>`, `<inequality>${sub(variable("n"), range(3))}</inequality>`)}</or>`, "x = a | n <> 3"],
      [`<not>${sub(`<equality>${sub(variable("x"), colour("a"))}</equality>`)}</not>`, "!(x = a)"],
      [`<imply>${sub(`<equality>${sub(variable("x"), colour("a"))}</equality>`, `<greaterthan>${sub(variable("n"), range(1))}</greaterthan>`)}</imply>`, "x <> a | n > 1"],
    ])("a condition: %#", (term, expected) => {
      expect(guard(term)).toBe(expected);
    });

    it("the classes of a partition", () => {
      const element = (id: string) => `<partitionelementof refpartition="half">${sub(variable(id))}</partitionelementof>`;
      const words = guard(`<gtp>${sub(element("x"), `<partitionelementof refpartition="half">${sub(colour("a"))}</partitionelementof>`)}</gtp>`)!;
      const net = emptyNet("coloured", "n");
      net.declarations = { colourSets: [{ name: "S", type: "enum", values: ["a", "b", "c"] }], variables: [{ name: "x", colourSet: "S" }], constants: [] };
      net.places = [{ id: "p", name: "p", x: 0, y: 0, marking: "all(S)", colourSet: "S" }];
      net.transitions = [{ id: "t", name: "t", x: 0, y: 0, guard: words }];
      net.arcs = [{ id: "f", source: "p", target: "t", kind: "read", inscription: "x" }];
      expect(lts(net).edges.map((e) => /x=\w/.exec(e)![0])).toEqual(["x=b", "x=c"]);
    });

    it("what has no counterpart is named", () => {
      const strange = file(place("p", typed("S")) + transition("t") + arc("f", "t", "p", label("hlinscription", "<unknown/>")), { type: "symmetricnet", declarations });
      const { net, warnings } = read(strange);
      expect(net.netClass).toBe("pt");
      expect(warnings.join()).toContain("the term <unknown> in the inscription of the arc from t to p");
      // With a text beside it, the text is kept.
      const both = read(strange.replace("<hlinscription>", "<hlinscription><text>1`x</text>"));
      expect(both.net.netClass).toBe("coloured");
      expect(both.net.arcs[0].inscription).toBe("1`x");
    });
  });

  it.each([
    ["an attribute, as TAPAAL has it", "", `type="inhibitor"`],
    ["an attribute of older TAPAAL files", "", `type="tapnInhibitor"`],
    ["an element with a value, as PIPE has it", `<type value="inhibitor"/>`, ""],
    ["an element with a text", "<type><text>inhibitor</text></type>", ""],
    ["an element as PM4Py has it", "<arctype><text>inhibitor</text></arctype>", ""],
  ])("an inhibitor arc: %s", (_, labels, attributes) => {
    const { net, warnings } = read(file(place("p") + transition("t") + arc("f", "p", "t", `<inscription><text>2</text></inscription>${labels}`, attributes)));
    expect(net).toMatchObject({ netClass: "xpt", arcs: [{ kind: "inhibitor", inscription: "2" }] });
    expect(warnings).toEqual([]);
  });

  describe("TAPAAL", () => {
    it("attributes instead of labels", () => {
      const { net, warnings } = read(`<pnml xmlns="http://www.informatik.hu-berlin.de/top/pnml/ptNetb"><constant name="K" value="3"/><net active="true" id="Net" type="P/T net">
        <place id="P0" name="Start" initialMarking="2" invariant="&lt; inf" positionX="30" positionY="45" nameOffsetX="0" nameOffsetY="0"/>
        <transition id="T0" name="Go" positionX="100" positionY="45" priority="0" urgent="false" infiniteServer="false"/>
        <arc id="A0" inscription="[0,inf)" source="P0" target="T0" type="timed" weight="K"><arcpath arcPointType="0" id="0" xCoord="30" yCoord="45"/><arcpath arcPointType="0" id="1" xCoord="60" yCoord="99"/><arcpath arcPointType="0" id="2" xCoord="100" yCoord="45"/></arc>
        <arc id="A1" inscription="1" source="T0" target="P0" type="normal" weight="2"/>
      </net></pnml>`);
      expect(net.places).toEqual([{ id: "P0", name: "Start", x: 30, y: 45, marking: "2" }]);
      expect(net.transitions).toEqual([{ id: "T0", name: "Go", x: 100, y: 45 }]);
      expect(net.arcs).toEqual([
        { id: "A0", source: "P0", target: "T0", kind: "normal", inscription: "K", points: [{ x: 60, y: 99 }] },
        { id: "A1", source: "T0", target: "P0", kind: "normal", inscription: "2" },
      ]);
      expect(net.declarations.constants).toEqual([{ name: "K", value: "3" }]);
      expect(warnings).toEqual([]);
    });

    it("elements for each kind of arc", () => {
      const { net } = read(
        file(
          place("p", "", `initialMarking="1"`) +
            place("q") +
            transition("t") +
            `<inputArc id="a" source="p" target="t"><inscription><value>[0,inf)</value></inscription></inputArc>` +
            `<outputArc id="b" source="t" target="q"><inscription><value>1</value></inscription></outputArc>` +
            `<inhibitorArc id="c" source="q" target="t"/>` +
            `<transportArc id="d" source="q" transition="t" target="p"/>`,
        ),
      );
      expect(net.arcs.map((a) => [a.source, a.target, a.kind, a.inscription])).toEqual([
        ["p", "t", "normal", "1"],
        ["t", "q", "normal", "1"],
        ["q", "t", "inhibitor", "1"],
        ["q", "t", "normal", "1"],
        ["t", "p", "normal", "1"],
      ]);
      expect(new Set(net.arcs.map((a) => a.id)).size).toBe(5);
    });

    it("says what of the time is lost, if there is any", () => {
      const timed = (attributes: string, more = "") => read(file(place("p", "", attributes) + transition("t", "", more))).warnings.join();
      expect(timed(`invariant="&lt; inf"`, `priority="1" urgent="false"`)).toBe("");
      expect(timed(`invariant="&lt;= 5"`, `urgent="true"`)).toContain("the age limits of places, the urgency of transitions");
    });

    it("limits of inhibitor arcs between colours", () => {
      const limited = (labels: string, weight: number) =>
        read(file(place("p", typed("S")) + transition("t") + arc("f", "p", "t", labels, `type="inhibitor" weight="${weight}"`), { declarations: ABC + variables("S", "x") }));
      expect(limited(label("hlinscription", tokens(1, colour("b"))), 3).net.arcs[0].inscription).toBe("3`b");
      // Without a colour it counts the tokens of all colours together, which is the same for one.
      const any = limited("", 1);
      expect(any.net.arcs[0].inscription).toBe("1`all(S)");
      expect(any.warnings).toEqual([]);
      expect(limited("", 2).warnings.join()).toContain("counts the tokens of all colours together");
    });
  });

  describe("PIPE", () => {
    const pipe = (marking: string, inscription: string, more = "") =>
      read(file(`<place id="P"><name><value>P</value></name>${at}<initialMarking><value>${marking}</value></initialMarking><capacity><value>0</value></capacity></place>` + transition("T", more) + arc("f", "P", "T", `<inscription><value>${inscription}</value></inscription><type value="normal"/>`), { type: "P/T net" }));

    it("one class of tokens", () => {
      const { net, warnings } = pipe("Default,2", "Default,1");
      expect(net).toMatchObject({ netClass: "pt", places: [{ marking: "2" }], arcs: [{ inscription: "1" }] });
      expect(net.places[0].capacity).toBeUndefined();
      expect(warnings).toEqual([]);
    });

    it("several classes of tokens are colours", () => {
      const { net } = pipe("Default,2,Red,1", "Default,0,Red,1");
      expect(net.netClass).toBe("coloured");
      expect(net.declarations.colourSets).toEqual([{ name: "TokenClass", type: "enum", values: ["Default", "Red"] }]);
      expect(net.places[0]).toMatchObject({ marking: "2`Default ++ 1`Red", colourSet: "TokenClass" });
      expect(net.arcs[0].inscription).toBe("1`Red");
      expect(lts(net).states).toHaveLength(2);
    });

    it("rates and timing are lost, and that is said", () => {
      expect(pipe("Default,1", "Default,1", "<rate><value>1.0</value></rate><timed><value>false</value></timed>").warnings).toEqual([]);
      expect(pipe("Default,1", "Default,1", "<rate><value>2.5</value></rate><timed><value>true</value></timed>").warnings.join()).toContain("the rates and the timing of transitions");
    });
  });

  it("arcs with an id that is taken get another one", () => {
    const { net } = read(file(place("p") + transition("t") + arc("p", "p", "t") + arc("f", "t", "p") + arc("f", "p", "t")));
    expect(net.arcs).toHaveLength(3);
    expect(new Set([...net.arcs, ...net.places, ...net.transitions].map((x) => x.id)).size).toBe(5);
  });

  describe("where labels stand", () => {
    const labels = (...offsets: [number, number][]) =>
      read(file(offsets.map(([x, y], i) => `<place id="p${i}"><name><text>p${i}</text><graphics><offset x="${x}" y="${y}"/></graphics></name><graphics><position x="${200 + 300 * i}" y="400"/></graphics></place>`).join(""))).net.places.map((p) => p.labelOffset);

    it("counted from the centre of the node, as in the standard", () => {
      // Here a label stands 35 below the centre of a place when it has not been moved.
      expect(labels([0, 35], [50, -10], [3, 5])).toEqual([undefined, { x: 50, y: -45 }, undefined]);
    });

    it("written as absolute positions, as WoPeD does", () => {
      expect(labels([200, 440], [560, 400])).toEqual([{ x: 0, y: 5 }, { x: 60, y: -35 }]);
    });
  });

  it("colours that cannot be shown are left out", () => {
    const filled = (c: string) => read(file(`<place id="p"><graphics><position x="0" y="0"/><fill color="${c}"/></graphics></place>`));
    expect(filled("#ff0000").net.places[0].color).toBe("#ff0000");
    expect(filled("rgb(255,0,0)").net.places[0].color).toBe("rgb(255,0,0)");
    const odd = filled("url(http://example.org/x)");
    expect(odd.net.places[0].color).toBeUndefined();
    expect(odd.warnings.join()).toContain("Colours such as");
  });
});

/** The net that other tools find in a file: without our own blocks. */
function seenByOthers(net: Net): { net: Net; told: string[]; xml: string } {
  const told: string[] = [];
  const doc = new DOMParser().parseFromString(exportPnml(net, (w) => told.push(w)), "application/xml");
  for (const block of Array.from(doc.getElementsByTagName("toolspecific"))) block.parentNode!.removeChild(block);
  const xml = new XMLSerializer().serializeToString(doc);
  return { net: importPnml(xml, parser()), told, xml };
}

const SPECIAL = /no inhibitor and reset arcs/;

function make(netClass: NetClass, places: Partial<Net["places"][number]>[], transitions: Partial<Net["transitions"][number]>[], arcs: [string, string, string?, Net["arcs"][number]["kind"]?][], declarations: Partial<Net["declarations"]> = {}): Net {
  const net = emptyNet(netClass, "net");
  net.places = places.map((p) => ({ id: p.name!, name: p.name!, x: 0, y: 0, marking: "", ...p }));
  net.transitions = transitions.map((t) => ({ id: t.name!, name: t.name!, x: 0, y: 0, ...t }));
  net.arcs = arcs.map(([source, target, inscription = "1", kind = "normal"], i) => ({ id: `a${i}`, source, target, inscription, kind }));
  net.declarations = { ...net.declarations, ...declarations };
  return net;
}

describe("PNML files for other tools", () => {
  /** The file holds the whole net for us, and one that behaves the same for others. */
  function sameForOthers(net: Net, hide: string[] = []): { net: Net; told: string[]; xml: string } {
    expect(importPnmlWithWarnings(exportPnml(net), parser())).toEqual({ net, warnings: [] });
    const others = seenByOthers(net);
    const without = (states: string[]) => states.map((s) => s.split(",").filter((p) => !hide.some((h) => p.startsWith(`${h}=`))).join(",")).sort();
    const [a, b] = [lts(net), lts(others.net)];
    expect(without(b.states)).toEqual(a.states);
    expect(b.edges).toHaveLength(a.edges.length);
    return others;
  }

  it("markings and weights are numbers", () => {
    const net = make("xpt", [{ name: "p", marking: "N + 1" }, { name: "q" }], [{ name: "t" }], [["p", "t", "N"], ["t", "q", "2 * N"]], { constants: [{ name: "N", value: "2" }] });
    const { net: seen, told } = sameForOthers(net);
    expect(seen.places.map((p) => p.marking)).toEqual(["3", ""]);
    expect(seen.arcs.map((a) => a.inscription)).toEqual(["2", "4"]);
    expect(told).toEqual([]);
  });

  it("read and equal arcs", () => {
    const net = make("xpt", [{ name: "p", marking: "3" }, { name: "q", marking: "2" }, { name: "r" }], [{ name: "t" }, { name: "u" }, { name: "v" }], [
      ["p", "t", "2", "read"],
      ["p", "t", "1"],
      ["q", "u", "2", "equal"],
      ["u", "r"],
      ["u", "q"],
      ["r", "v", "1", "read"],
      ["r", "v", "1"],
      ["r", "v", "3", "inhibitor"],
      ["r", "v", "2", "inhibitor"],
      ["v", "q"],
    ]);
    net.places[1].capacity = 4;
    const { net: seen, told } = sameForOthers(net, ["q_free"]);
    expect(told.every((w) => SPECIAL.test(w))).toBe(true);
    // Tools do not agree on what several arcs between two nodes mean, so there is one of each kind.
    const kinds = seen.arcs.map((a) => `${a.source} ${a.target} ${a.kind}`);
    expect(new Set(kinds).size).toBe(kinds.length);
  });

  it("capacities", () => {
    const net = make("xpt", [{ name: "p", marking: "5" }, { name: "q", marking: "1", capacity: 3 }], [{ name: "t" }, { name: "u" }], [["p", "t"], ["t", "q", "2"], ["q", "u"]]);
    const { net: seen, told } = sameForOthers(net, ["q_free"]);
    expect(seen.places.map((p) => [p.name, p.marking])).toEqual([["p", "5"], ["q", "1"], ["q_free", "2"]]);
    expect(told).toEqual([]);
  });

  it("copies of a place are one place, and coarse nodes are none", () => {
    const net = make(
      "xpt",
      [{ name: "p", marking: "2", logical: true }, { name: "box", coarse: true }, { name: "p", id: "p2", marking: "2", logical: true, x: 50 }, { name: "q", parent: "box" }],
      [{ name: "t" }, { name: "T", coarse: true }],
      [["p", "t"], ["p2", "t"], ["t", "q"], ["box", "T"]],
    );
    const { net: seen } = sameForOthers(net);
    expect(seen.places.map((p) => p.name)).toEqual(["p", "q"]);
    expect(seen.transitions.map((t) => t.name)).toEqual(["t"]);
    expect(seen.arcs.map((a) => a.inscription)).toEqual(["2", "1"]);
  });

  it("modifier arcs take no tokens", () => {
    const net = make("stochastic", [{ name: "p", marking: "1" }, { name: "q" }], [{ name: "t", rate: "p" }], [["p", "t", "1", "modifier"], ["t", "q"], ["q", "t", "1", "inhibitor"]]);
    const { net: seen, told } = seenByOthers(net);
    expect(seen.arcs.map((a) => `${a.source} ${a.target}`)).toEqual(["t q", "q t"]);
    expect(told.join()).toContain("Times and rates are not known to other tools.");
    expect(importPnml(exportPnml(net), parser())).toEqual(net);
  });

  it("ids are names, and numbers have no exponent", () => {
    const net = make("pt", [{ id: "1", name: "first" }, { id: "a b", name: "second", x: 1.5e-7, y: 1e21 }, { id: "a_b", name: "third" }], [{ id: "é", name: "t" }], [["1", "é"], ["é", "a b"], ["a_b", "é"]]);
    net.arcs[0].id = "0-1";
    const xml = exportPnml(net);
    const ids = [...xml.matchAll(/ id="([^"]*)"/g)].map((m) => m[1]);
    expect(ids.filter((id) => !/^[A-Za-z_][\w.-]*$/.test(id))).toEqual([]);
    expect(new Set(ids).size).toBe(ids.length);
    expect(xml).toContain(`<position x="0.00000015" y="1000000000000000000000"/>`);
    expect(importPnml(xml, parser())).toEqual(net);
  });

  it("labels stand where they stand here", () => {
    const net = make("pt", [{ name: "p", labelOffset: { x: 10, y: -5 } }], [{ name: "t", labelOffset: { x: 0, y: 60 } }], []);
    const xml = exportPnml(net);
    // From the centre of the node. The line breaks would be part of the name for some tools.
    expect(xml).toContain(`<graphics><offset x="10" y="30"/></graphics>`);
    expect(xml).toContain(`<graphics><offset x="0" y="32"/></graphics>`);
    expect(importPnml(xml, parser())).toEqual(net);
    expect(seenByOthers(net).net.places[0].labelOffset).toEqual({ x: 10, y: -5 });
  });

  const PHIL: ColourSetDecl = { name: "Phil", type: "enum", values: ["a", "b", "c"] };
  const N: ColourSetDecl = { name: "N", type: "int", min: 0, max: 3 };
  const declarations = {
    colourSets: [{ name: "Dot", type: "dot" } as ColourSetDecl, PHIL, N, { name: "Pair", type: "product", components: ["Phil", "N"] } as ColourSetDecl, { name: "Odd", type: "subset", components: ["N"], predicate: "x % 2 = 1" } as ColourSetDecl],
    variables: [{ name: "x", colourSet: "Phil" }, { name: "y", colourSet: "Phil" }, { name: "n", colourSet: "N" }, { name: "m", colourSet: "N" }],
    constants: [{ name: "two", value: "2" }],
    functions: [{ name: "next", params: ["v"], body: "(v + 1) % 4" }],
  };

  it("nothing in our own blocks looks like a part of the net to TAPAAL", () => {
    const net = make("coloured", [{ name: "p", colourSet: "Phil", marking: "all(Phil)" }, { name: "p", id: "p2", colourSet: "Phil", marking: "all(Phil)", logical: true }], [{ name: "t" }], [["p", "t", "x"]], declarations);
    net.places[0].logical = true;
    const doc = new DOMParser().parseFromString(exportPnml(net), "application/xml");
    const inside = Array.from(doc.getElementsByTagName("toolspecific")).flatMap((b) => Array.from(b.getElementsByTagName("*")).map((e) => e.tagName));
    for (const name of ["place", "transition", "arc", "inputArc", "outputArc", "transportArc", "inhibitorArc", "variable", "queries", "query", "k-bound"]) expect(inside).not.toContain(name);
    expect(importPnml(exportPnml(net), parser())).toEqual(net);
  });

  it("colours, conditions and tokens have terms", () => {
    const net = make(
      "coloured",
      [
        { name: "p", colourSet: "Phil", marking: "2`a ++ b" },
        { name: "q", colourSet: "Pair" },
        { name: "r", colourSet: "N", marking: "all(N)" },
        { name: "k", colourSet: "Dot", marking: "2" },
      ],
      [{ name: "t", guard: "x <> c & (n < two | n = 3)" }, { name: "u", guard: "!(x = b) and n >= 1" }],
      [
        ["p", "t", "x"],
        ["r", "t", "n"],
        ["t", "q", "1`(succ(x), n) ++ two`(x, n)"],
        ["k", "t", ""],
        ["q", "u", "(x, n)"],
        ["u", "p", "x"],
        ["p", "u", "2`x", "inhibitor"],
      ],
      declarations,
    );
    const { told, xml } = sameForOthers(net);
    expect(told.every((w) => SPECIAL.test(w))).toBe(true);
    expect(xml).not.toContain("<not>");
  });

  it("colours that an arc works out are variables of their own", () => {
    const net = make("coloured", [{ name: "p", colourSet: "N", marking: "0" }, { name: "q", colourSet: "Pair" }], [{ name: "t", guard: "n + 1 < 4" }], [["p", "t", "n"], ["t", "p", "next(n)"], ["t", "q", "(pred(succ(x)), next(n))"], ["q", "t", "3`(x, n)", "inhibitor"]], declarations);
    net.arcs[3].inscription = "1`(x, next(n))";
    const { net: seen, told } = seenByOthers(net);
    expect(told.every((w) => SPECIAL.test(w))).toBe(true);
    expect(importPnml(exportPnml(net), parser())).toEqual(net);
    expect(seen.declarations.variables.length).toBeGreaterThan(net.declarations.variables.length);
    expect(lts(seen).states).toEqual(lts(net).states);
  });

  it("numbers that count in a circle are an enumeration", () => {
    const net = make("coloured", [{ name: "p", colourSet: "N", marking: "3" }], [{ name: "t" }], [["p", "t", "n"], ["t", "p", "succ(n, N)"]], declarations);
    const { xml, told } = sameForOthers(net);
    expect(xml).toContain("<successor>");
    expect(told).toEqual([]);
  });

  it("says what other tools do not get to know", () => {
    const told = (net: Net) => seenByOthers(net).told.join("\n");
    expect(told(make("xpt", [{ name: "p" }], [{ name: "t" }], [["p", "t", "1", "inhibitor"]]))).toMatch(SPECIAL);
    expect(told(make("xpt", [{ name: "p" }, { name: "q" }], [{ name: "t" }], [["p", "t", "q + 1"]]))).toContain("depend on the marking");
    expect(told(make("continuous", [{ name: "p", marking: "0.5", continuous: true }], [], []))).toContain("not whole numbers");
    const modulo = make("modulo", [{ name: "p", marking: "1" }], [{ name: "t" }], [["p", "t"]]);
    modulo.modulus = 2;
    expect(told(modulo)).toContain("modulo");
    expect(told(make("coloured", [{ name: "p", colourSet: "N" }], [{ name: "t" }], [["p", "t", "when(n = 1, 2`n)"]], declarations))).toContain("tokens under a condition. PNML has no term for that");
    // Coloured continuous nets move and hold parts of tokens.
    const parts = make("colouredContinuous", [{ name: "p", colourSet: "N", marking: "0.5`1" }, { name: "q", colourSet: "N" }], [{ name: "t" }], [["p", "t", "0.1`n"], ["t", "q", "0.1`n ++ 2`1"], ["q", "t", "0.5`n", "inhibitor"], ["q", "t", "0.5`n", "read"]], declarations);
    expect(told(parts)).toContain("The initial marking of p uses an amount of tokens that is not a whole number");
    for (const [from, to] of [["p", "t"], ["t", "q"], ["q", "t"]]) expect(told(parts)).toContain(`The inscription of the arc from ${from} to ${to} uses an amount of tokens that is not a whole number`);
    expect(importPnml(exportPnml(parts), parser())).toEqual(parts);
    // A plain net has nothing to say.
    expect(told(make("pt", [{ name: "p", marking: "1" }], [{ name: "t" }], [["p", "t"]]))).toBe("");
  });

  it("random nets behave the same", () => {
    for (let seed = 1; seed <= 60; seed++) {
      const net = randomNet(seed, "xpt", ["read", "inhibitor", "reset", "equal"]);
      const others = seenByOthers(net);
      expect(lts(others.net), `net ${seed}`).toEqual(lts(net));
      expect(importPnmlWithWarnings(exportPnml(net), parser())).toEqual({ net, warnings: [] });
    }
  });

  it("a net with mistakes in it can be written and read again", () => {
    const net = make("coloured", [{ name: "p", colourSet: "Nowhere", marking: "((" }, { name: "q", marking: "unknown" }], [{ name: "t", guard: "x +" }], [["p", "t", "1`"], ["t", "q", "f(x)"]], { ...declarations, functions: [{ name: "f", params: ["v"], body: "f(v)" }] });
    expect(importPnml(exportPnml(net), parser())).toEqual(net);
  });
});
