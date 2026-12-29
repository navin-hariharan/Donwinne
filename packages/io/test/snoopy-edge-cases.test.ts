import { describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { ArcKind, CompiledNet, Marking, Net, compile, emptyNet, enabledBindings, fire, initialMarking, showTokens } from "@pns/core";
import { exportSnoopyWithWarnings, exportTina, importSnoopy } from "@pns/io";
import { timedEnabled, timedInit } from "@pns/sim";

const parser = new DOMParser({ onError: () => {} });
const read = (xml: string) => importSnoopy(xml, parser);

// ---------------------------------------------------------------------------------------------
// Small files laid out as Snoopy writes them

const attribute = (name: string, value: string) => `<attribute name="${name}"><![CDATA[${value}]]></attribute>`;

function list(name: string, labels: string[], rows: string[][], activeCol = 0): string {
  const cells = (tag: string, texts: string[]) => texts.map((t, i) => `<${tag} nr="${i}"><![CDATA[${t}]]></${tag}>`).join("");
  return `<attribute name="${name}" type="ColList"><colList row_count="${rows.length}" col_count="${labels.length}" active_row="0" active_col="${activeCol}">
    <colList_head>${cells("colList_colLabel", labels)}</colList_head>
    <colList_body>${rows.map((r, i) => `<colList_row nr="${i}">${cells("colList_col", r)}</colList_row>`).join("")}</colList_body></colList></attribute>`;
}

const node = (id: number, name: string, attributes = "", graphics = 1) =>
  `<node id="${id}" net="1"${graphics > 1 ? ' logic="1"' : ""}>${attribute("Name", name)}${attribute("Logic", graphics > 1 ? "1" : "0")}${attributes}<graphics count="${graphics}">${Array.from(
    { length: graphics },
    (_, i) => `<graphic id="${id}0${i}" net="1" x="${id * 10 + i * 100}" y="50"/>`,
  ).join("")}</graphics></node>`;

/** An edge between two nodes; `from` and `to` say which copy of a logical node it is drawn at. */
const edge = (source: number, target: number, attributes = attribute("Multiplicity", "1"), from = 0, to = 0, bend = "") =>
  `<edge id="${source}${target}" net="1" source="${source}" target="${target}">${attributes}<graphics count="1"><graphic id="${source}9${target}" source="${source}0${from}" target="${target}0${to}"><points count="${bend ? 3 : 2}"><point x="0" y="0"/>${bend}<point x="9" y="9"/></points></graphic></graphics></edge>`;

type Groups = Record<string, string[]>;
const group = (kind: "node" | "edge" | "metadata", groups: Groups) =>
  `<${kind}classes>${Object.entries(groups)
    .map(([name, items]) => `<${kind}class count="${items.length}" name="${name}">${items.join("")}</${kind}class>`)
    .join("")}</${kind}classes>`;
const file = (netClass: string, nodes: Groups, edges: Groups, metadata: Groups = {}) =>
  `<?xml version="1.0" encoding="UTF-8"?><Snoopy version="2" revision="2.0"><netclass name="${netClass}"/>${group("node", nodes)}${group("edge", edges)}${group("metadata", metadata)}</Snoopy>`;
const meta = (attributes: string) => `<metadata id="7" net="1">${attributes}</metadata>`;

const expression = (text: string) => list("ExpressionList", ["Expression set", "Expression"], [["Main", text]]);
const guard = (text: string) => list("GuardList", ["Guard set", "Guard"], [["Main", text]]);
const marking = (rows: string[][]) => list("MarkingList", ["Main: Color(s)", "Main: Marking", "Product Color"], rows);
const colourSets = (basic: string[][], structured: string[][] = []): Groups => ({
  "Basic Colorset Class": [meta(list("ColorsetList", ["Name", "Type", "Colors", "Place color", "Show"], basic))],
  "Structured Colorset Class": [meta(list("StructuredColorsetList", ["Name", "Type", "Component color sets", "Colors", "Place color", "Show"], structured))],
});
const variables = (rows: string[][]): Groups => ({ "Variable Class": [meta(list("VariableList", ["Name", "Color Set", "Comment"], rows))] });
const functions = (rows: string[][]): Groups => ({
  "Function Class": [meta(attribute("Name", "NewFunction") + list("FunctionList", ["Return type", "Function name", "Parameter list", "Function body", "Comment", "Show"], rows))],
});
const constants = (rows: [name: string, type: string, value: string][]): Groups => ({
  "Constant Class1": rows.map(([name, type, value]) => meta(attribute("Name", name) + attribute("Group", "all") + attribute("Type", type) + list("ValueList", ["Value set", "Value"], [["Main", value]]))),
});
const oldConstants = (rows: string[][]): Groups => ({ "Constant Class": [meta(list("ConstantList", ["Name", "Type", "Value", "Comment", "Group"], rows))] });

/** The tokens of a place as text. */
function tokens(cn: CompiledNet, M: Marking, place: string): string {
  const p = cn.places.find((x) => x.name === place)!;
  return showTokens(cn, M[p.slot]);
}
function start(net: Net, place: string): string {
  const cn = compile(net);
  expect(cn.problems.filter((p) => p.severity === "error")).toEqual([]);
  return tokens(cn, initialMarking(cn), place);
}
/** What `place` holds after each way to fire the first transition. */
function after(net: Net, place: string): string[] {
  const cn = compile(net);
  expect(cn.problems.filter((p) => p.severity === "error")).toEqual([]);
  const M = initialMarking(cn);
  return enabledBindings(cn, 0, M)
    .bindings.map((b) => tokens(cn, fire(cn, 0, b, M), place))
    .sort();
}
const again = (net: Net) => read(exportSnoopyWithWarnings(net).xml).net;

// ---------------------------------------------------------------------------------------------

describe("logical transitions", () => {
  const xml = file(
    "Petri Net",
    { Place: [node(1, "a", attribute("Marking", "1")), node(2, "b", attribute("Marking", "0"))], Transition: [node(3, "t", "", 2)] },
    { Edge: [edge(1, 3, undefined, 0, 0, '<point x="5" y="6"/>'), edge(3, 2, undefined, 1, 0, '<point x="7" y="8"/>')] },
  );
  it("are one transition with the arcs of all copies", () => {
    const { net, warnings } = read(xml);
    expect(net.transitions).toHaveLength(1);
    expect(net.arcs).toHaveLength(2);
    expect(after(net, "b")).toEqual(["1"]);
    expect(warnings.join()).toMatch(/copies of "t" were joined/);
  });
  it("keep the bend points of arcs to the copy that stays, and drop the others", () => {
    const { net } = read(xml);
    expect(net.arcs.map((a) => a.points)).toEqual([[{ x: 10, y: 12 }], undefined]);
  });
});

describe("scheduled transitions", () => {
  const net = (rate: string) => {
    const n = emptyNet("stochastic", "n");
    n.places = [{ id: "p", name: "p", x: 0, y: 0, marking: "" }];
    n.transitions = [{ id: "t", name: "t", x: 0, y: 0, kind: "scheduled", rate }];
    n.arcs = [{ id: "a", source: "t", target: "p", kind: "normal", inscription: "1" }];
    return n;
  };
  const cells = (rate: string) => [...exportSnoopyWithWarnings(net(rate)).xml.matchAll(/<colList_col nr="([123])"><!\[CDATA\[(.*?)\]\]>/g)].slice(0, 3).map((m) => m[2]);
  it("write a single firing time as one firing, not one for ever", () => {
    expect(cells("5")).toEqual(["5", "0", "5"]);
    expect(cells("FixedTimedFiring_Single(5)")).toEqual(["5", "0", "5"]);
    expect(again(net("5")).transitions[0].rate).toBe("5");
  });
  it("write begin, repetition and end", () => {
    expect(cells("1, 2")).toEqual(["1", "2", "_SimEnd"]);
    expect(cells("FixedTimedFiring_Periodic(1, 2, 9)")).toEqual(["1", "2", "9"]);
    expect(cells("")).toEqual(["_SimStart", "1", "_SimEnd"]);
  });
  it("do not take the commas inside a call for separators", () => {
    expect(cells("min(1, 2), 3, 9")).toEqual(["min(1, 2)", "3", "9"]);
  });
  it("read a repetition of 0 as a single firing", () => {
    const xml = file(
      "Stochastic Petri Net",
      { "Scheduled Transition": [node(3, "t", list("PeriodicList", ["Periodic List", "Begin", "Repetition", "End"], [["Main", "4", "0", "9"]]))] },
      {},
    );
    expect(read(xml).net.transitions[0].rate).toBe("4");
  });
});

describe("modulo nets", () => {
  const modulo = (edges: Groups) =>
    file("Modulo Petri Net", { Place: [node(1, "a", attribute("Marking", "4"))], Transition: [node(3, "t")], Modulo: [node(5, "", attribute("Modulo", "5"))] }, edges);
  it("read undirected edges, which add to the place", () => {
    const { net, warnings } = read(modulo({ "Undirected Edge": [edge(1, 3, attribute("Multiplicity", "3"))] }));
    expect(warnings).toEqual([]);
    expect(net.arcs).toMatchObject([{ source: net.transitions[0].id, target: net.places[0].id, inscription: "3" }]);
    expect(after(net, "a")).toEqual(["2"]);
  });
  it("write undirected edges, so that Snoopy plays the net modulo m", () => {
    const { net } = read(modulo({ "Undirected Edge": [edge(1, 3, attribute("Multiplicity", "3"))] }));
    const flipped: Net = { ...net, arcs: [{ ...net.arcs[0], source: net.arcs[0].target, target: net.arcs[0].source }] };
    expect(after(flipped, "a")).toEqual(["1"]);
    const { xml, warnings } = exportSnoopyWithWarnings(flipped);
    expect(warnings).toEqual([]);
    expect(xml).toMatch(/<edgeclass count="1" name="Undirected Edge">/);
    expect(after(read(xml).net, "a")).toEqual(["1"]);
  });
  it("write the arcs both ways between a place and a transition as one edge", () => {
    const net = emptyNet("modulo", "m");
    net.modulus = 5;
    net.places = [{ id: "p", name: "a", x: 0, y: 0, marking: "1" }];
    net.transitions = [{ id: "t", name: "t", x: 0, y: 0 }];
    net.arcs = [
      { id: "a1", source: "p", target: "t", kind: "normal", inscription: "3" },
      { id: "a2", source: "t", target: "p", kind: "normal", inscription: "1" },
    ];
    expect(after(net, "a")).toEqual(["4"]);
    expect(again(net).arcs).toHaveLength(1);
    expect(after(again(net), "a")).toEqual(["4"]);
  });
  it("say that directed edges are played differently", () => {
    expect(read(modulo({ Edge: [edge(1, 3)] })).warnings.join()).toMatch(/directed edges/);
  });
});

/** A coloured net with places a and b of the colour set CS and a transition between them. */
const colouredNet = (o: { cs?: string; rows?: string[][]; in?: string; out?: string; guard?: string; declarations: Groups; labels?: string; netClass?: string; place?: string; transition?: string }) =>
  file(
    o.netClass ?? "Colored Petri Net",
    {
      [o.place ?? "Place"]: [
        node(1, "a", (o.labels ?? marking(o.rows ?? [["all()", "1", "()"]])) + attribute("Colorset", o.cs ?? "CS")),
        node(2, "b", marking([]) + attribute("Colorset", o.cs ?? "CS")),
      ],
      [o.transition ?? "Transition"]: [node(3, "t", o.guard === undefined ? "" : guard(o.guard))],
    },
    { Edge: [edge(1, 3, expression(o.in ?? "x")), edge(3, 2, expression(o.out ?? "x"))] },
    o.declarations,
  );

describe("colours of a Snoopy file", () => {
  const x = variables([["x", "CS", ""]]);
  it("may be ranges of names", () => {
    const { net, warnings } = read(colouredNet({ declarations: { ...colourSets([["CS", "enum", "a-c", "", "0"]]), ...x } }));
    expect(warnings).toEqual([]);
    expect(net.declarations.colourSets.find((c) => c.name === "CS")!.values).toEqual(["a", "b", "c"]);
    expect(start(net, "a")).toBe("a++b++c");
  });
  it("may be groups of names that are combined", () => {
    const { net } = read(colouredNet({ declarations: { ...colourSets([["CS", "enum", "[g][1-2][x,y]", "", "0"]]), ...x } }));
    expect(net.declarations.colourSets.find((c) => c.name === "CS")!.values).toEqual(["g1x", "g1y", "g2x", "g2y"]);
  });
  it("may have a constant as a bound", () => {
    const { net, warnings } = read(colouredNet({ declarations: { ...colourSets([["CS", "int", "1-N", "", "0"]]), ...x, ...constants([["N", "int", "3"]]) } }));
    expect(net.declarations.colourSets.find((c) => c.name === "CS")).toEqual({ name: "CS", type: "int", min: 1, max: 3 });
    expect(warnings.join()).toMatch(/"CS" \(1-N\) has the fixed bounds 1 and 3/);
  });
  it("may leave out numbers", () => {
    const { net } = read(colouredNet({ declarations: { ...colourSets([["CS", "int", "1,3,5-7", "", "0"]]), ...x } }));
    expect(start(net, "a")).toBe("1++3++5++6++7");
    expect(start(again(net), "a")).toBe("1++3++5++6++7");
  });
  it("may be a subset, in either list, by a condition or a list", () => {
    const of = (row: string[], inBasic: boolean) =>
      read(colouredNet({ declarations: { ...colourSets([["Row", "int", "1-6", "", "0"], ...(inBasic ? [row] : [])], inBasic ? [] : [row]), ...variables([["x", "CS", ""], ["r", "Row", ""]]) } })).net;
    expect(start(of(["CS", "Row", "r > 4", "", "", "0"], false), "a")).toBe("5++6");
    expect(start(of(["CS", "Row", "r > 4", "", "0"], true), "a")).toBe("5++6");
    expect(start(of(["CS", "Row", "2-3,6", "", "", "0"], false), "a")).toBe("2++3++6");
  });
  it("may be a subset of a product, with a variable for each part", () => {
    const { net, warnings } = read(
      colouredNet({
        in: "(r,c)",
        out: "(r,c)",
        declarations: {
          ...colourSets([["Row", "int", "1-2", "", "0"], ["Column", "int", "1-3", "", "0"]], [["Grid", "product", "Row,Column", "", "", "0"], ["CS", "Grid", "r%2=1&c%2=1|r%2=0&c%2=0", "", "", "0"]]),
          ...variables([["r", "Row", ""], ["c", "Column", ""]]),
        },
      }),
    );
    expect(warnings).toEqual([]);
    expect(start(net, "a")).toBe("(1,1)++(1,3)++(2,2)");
    expect(start(again(net), "a")).toBe("(1,1)++(1,3)++(2,2)");
  });
});

describe("constants of a coloured Snoopy file", () => {
  it("have the values of the new list, not those kept in the old one", () => {
    const { net } = read(
      colouredNet({
        rows: [["1", "N", ""]],
        declarations: {
          ...oldConstants([["N", "int", "12", "", ""], ["NewConstant", "int", "", "", ""]]),
          ...colourSets([["CS", "int", "1-N", "", "0"]]),
          ...variables([["x", "CS", ""]]),
          ...constants([["N", "int", "8"]]),
        },
      }),
    );
    expect(net.declarations.constants).toEqual([{ name: "N", value: "8" }]);
    expect(start(net, "a")).toBe("8`1");
  });
  it("are read from the old list if there is no new one", () => {
    const { net } = read(
      colouredNet({
        declarations: { ...oldConstants([["N", "int", "12", "", ""], ["NewConstant", "int", "", "", ""]]), ...colourSets([["CS", "int", "1-2", "", "0"]]), ...variables([["x", "CS", ""]]) },
      }),
    );
    expect(net.declarations.constants).toEqual([{ name: "N", value: "12" }]);
  });
  it("divide whole numbers if their type is int", () => {
    const { net } = read(
      colouredNet({
        rows: [["M", "1", ""]],
        declarations: { ...constants([["D", "int", "5"], ["M", "int", "D/2+1"], ["k", "double", "D/2"]]), ...colourSets([["CS", "int", "1-D", "", "0"]]), ...variables([["x", "CS", ""]]) },
      }),
    );
    expect(start(net, "a")).toBe("3");
    expect(compile(net).constants.get("k")).toBe(2.5);
    const back = again(net);
    expect(start(back, "a")).toBe("3");
    expect(compile(back).constants.get("k")).toBe(2.5);
  });
  it("hold a fuzzy number as a list in the value cell", () => {
    const xml = file("Fuzzy Stochastic Petri Net", { Place: [], Transition: [] }, {}, {
      "Constant Class": [meta(attribute("Name", "k") + attribute("Type", "TFN") + list("ValueList", ["Value set", "Value", "ConstA", "ConstB", "ConstC", "ConstD"], [["Main", "0.05,0.10,0.15", "", "", "", ""]]))],
    });
    const { net } = read(xml);
    expect(net.declarations.constants).toEqual([{ name: "k", value: "TFN(0.05, 0.10, 0.15)" }]);
    expect(again(net).declarations.constants).toEqual(net.declarations.constants);
  });
});

describe("markings of a coloured Snoopy file", () => {
  const declarations = { ...colourSets([["CS", "enum", "red,green,blue", "", "0"]]), ...variables([["x", "CS", ""]]) };
  it("mean every colour if the colour is left out, and nothing if the number is", () => {
    expect(start(read(colouredNet({ rows: [["", "2", ""]], declarations })).net, "a")).toBe("2`blue++2`green++2`red");
    expect(start(read(colouredNet({ rows: [["red", "", ""], ["green", "1", ""]], declarations })).net, "a")).toBe("green");
  });
  it("come from the marking set in use", () => {
    const labels = list("MarkingList", ["Main: Color(s)", "Main: Marking", "Product Color", "Second: Color(s)", "Second: Marking", "Product Color"], [["red", "1", "", "blue", "3", ""]], 1);
    expect(start(read(colouredNet({ labels, declarations })).net, "a")).toBe("3`blue");
  });
  it("may have two columns, as in files from before the third one", () => {
    const labels = list("MarkingList", ["Main: Color(s)", "Main: Marking"], [["red", "2"]]);
    expect(start(read(colouredNet({ labels, declarations })).net, "a")).toBe("2`red");
  });
  const grid = {
    ...colourSets([["CD", "int", "1-D", "", "0"], ["CE", "int", "1-D", "", "0"]], [["CS", "product", "CD,CE", "", "", "0"]]),
    ...variables([["x", "CD", ""], ["y", "CE", ""]]),
    ...constants([["D", "int", "5"], ["M", "int", "D/2+1"]]),
  };
  it("may be given by a condition, with a tuple of variables for the parts of a colour", () => {
    const { net } = read(colouredNet({ in: "(x,y)", out: "(x,y)", rows: [["x=M&y=M", "100", "(x,y)"], ["x=1&y>4", "2", "(y,x)"]], declarations: grid }));
    expect(start(net, "a")).toBe("100`(3,3)++2`(5,1)");
    // The colours still follow the constant.
    net.declarations.constants.find((c) => c.name === "M")!.value = "4";
    expect(start(net, "a")).toBe("100`(4,4)++2`(5,1)");
    expect(start(again(net), "a")).toBe("100`(4,4)++2`(5,1)");
  });
  it("are written colour by colour where Snoopy has no words for them", () => {
    const { net } = read(colouredNet({ in: "(x,y)", out: "(x,y)", rows: [["(1,2)", "D", ""]], declarations: grid }));
    net.places[0].marking = "D`(1,2) ++ 2`(1,1 + 2)";
    expect(start(net, "a")).toBe("5`(1,2)++2`(1,3)");
    const rows = [...exportSnoopyWithWarnings(net).xml.matchAll(/<colList_col nr="[012]"><!\[CDATA\[([^\]]*)\]\]>/g)].slice(0, 6).map((m) => m[1]);
    expect(rows).toEqual(["(1,2)", "5", "()", "(1,3)", "2", "()"]);
  });
  it("count the tokens of a place without colours", () => {
    const net = emptyNet("coloured", "dots");
    net.declarations.constants = [{ name: "N", value: "2" }];
    net.places = [{ id: "p", name: "a", x: 0, y: 0, marking: "N + 1" }, { id: "q", name: "b", x: 0, y: 0, marking: "" }];
    net.transitions = [{ id: "t", name: "t", x: 0, y: 0 }];
    net.arcs = [
      { id: "a1", source: "p", target: "t", kind: "normal", inscription: "2" },
      { id: "a2", source: "t", target: "q", kind: "normal", inscription: "N" },
    ];
    const { xml } = exportSnoopyWithWarnings(net);
    expect(xml).toContain("<![CDATA[2`dot]]>");
    expect(xml).toMatch(/<!\[CDATA\[dot\]\]>[^!]*<!\[CDATA\[N \+ 1\]\]>|<!\[CDATA\[dot\]\]>[^!]*<!\[CDATA\[N\+1\]\]>/);
    expect(start(read(xml).net, "a")).toBe("3`dot");
    expect(after(read(xml).net, "b")).toEqual(["2`dot"]);
  });
});

describe("colour expressions of a Snoopy file", () => {
  const ring = (type: string, colours: string) => ({ ...colourSets([["CS", type, colours, "", "0"]]), ...variables([["x", "CS", ""], ["y", "CS", ""]]) });
  it("have + and - for the next and the previous colour, all the way round", () => {
    const names = read(colouredNet({ rows: [["c", "1", ""]], out: "+x", declarations: ring("enum", "a-c") })).net;
    expect(after(names, "b")).toEqual(["a"]);
    const numbers = read(colouredNet({ rows: [["1", "1", ""]], out: "-x", declarations: ring("int", "1-4") })).net;
    expect(after(numbers, "b")).toEqual(["4"]);
    expect(after(read(colouredNet({ rows: [["3", "1", ""]], out: "+(+x)", declarations: ring("int", "1-4") })).net, "b")).toEqual(["1"]);
    for (const net of [names, numbers]) expect(after(again(net), "b")).toEqual(after(net, "b"));
  });
  it("write the next and the previous colour in Snoopy's way", () => {
    const { xml, warnings } = exportSnoopyWithWarnings(read(colouredNet({ out: "+x ++ 2`(-x)", declarations: ring("int", "1-4") })).net);
    expect(warnings).toEqual([]);
    expect(xml).toContain("<![CDATA[+x++2`-x]]>");
  });
  it("do not write a minus sign, which would mean the previous colour", () => {
    const { net } = read(colouredNet({ guard: "x=y", out: "y", declarations: ring("int", "1-4") }));
    net.transitions[0].guard = "x = -(-y)";
    expect(after(net, "b")).toEqual(["1", "2", "3", "4"]);
    expect(after(again(net), "b")).toEqual(["1", "2", "3", "4"]);
  });
  const pairs = {
    ...colourSets([["A", "enum", "a,b", "", "0"], ["B", "int", "1-3", "", "0"]], [["CS", "product", "A,B", "", "", "0"]]),
    ...variables([["x", "A", ""], ["y", "B", ""], ["z", "CS", ""]]),
  };
  it("pick a part of a colour, and move tokens under a condition", () => {
    const { net } = read(colouredNet({ in: "z", rows: [["(a,3)", "1", ""], ["(b,1)", "1", ""]], out: "[z:2>1](z:1,1) ++ [z:1=b]2`(z:1,z:2)", declarations: pairs }));
    expect(after(net, "b")).toEqual(["(a,1)", "2`(b,1)"]);
    expect(after(again(net), "b")).toEqual(["(a,1)", "2`(b,1)"]);
  });
  it("divide whole numbers", () => {
    const { net } = read(colouredNet({ rows: [["3", "1", ""]], out: "(x+1)/2 ++ x/2", declarations: ring("int", "1-4") }));
    expect(after(net, "b")).toEqual(["1++2"]);
    expect(after(again(net), "b")).toEqual(["1++2"]);
  });
  it("use all() for the colours of the place", () => {
    const { net } = read(colouredNet({ rows: [["1", "1", ""]], out: "all()", declarations: ring("int", "1-4") }));
    expect(after(net, "b")).toEqual(["1++2++3++4"]);
  });
  it("test whether a colour belongs to a set, also inside a function", () => {
    const { net, warnings } = read(
      colouredNet({
        guard: "linked(x,y)",
        out: "y",
        declarations: {
          ...colourSets([["CS", "int", "1-4", "", "0"]], [["Pairs", "product", "CS,CS", "", "", "0"], ["Links", "Pairs", "p=1&q=3|p=4&q=2", "", "", "0"]]),
          ...variables([["x", "CS", ""], ["y", "CS", ""], ["p", "CS", ""], ["q", "CS", ""]]),
          ...functions([["bool", "linked", "CS a,CS b", "(a,b) elemOf Links", "", "0"], ["", "NewFunction", "", "", "", "0"]]),
        },
      }),
    );
    expect(warnings).toEqual([]);
    expect(net.declarations.functions!.map((f) => f.name)).toEqual(["linked"]);
    expect(after(net, "b")).toEqual(["2", "3"]);
    expect(after(again(net), "b")).toEqual(["2", "3"]);
  });
  it("write a string colour in quotes", () => {
    const { net } = read(colouredNet({ rows: [["all()", "1", "()"]], guard: 'x="up"', declarations: ring("string", "up,down") }));
    expect(after(net, "b")).toEqual(["up"]);
    expect(exportSnoopyWithWarnings(net).xml).toContain('<![CDATA[x="up"]]>');
  });
  it("only compare the order of numbers, so an order of names is written with a note", () => {
    const n = emptyNet("coloured", "n");
    n.declarations.colourSets = [{ name: "Day", type: "enum", values: ["mon", "tue", "wed"] }, { name: "N", type: "int", min: 1, max: 3 }];
    n.declarations.variables = [{ name: "d", colourSet: "Day" }, { name: "i", colourSet: "N" }];
    n.transitions = ["d < wed", "i < 3", "d <> wed"].map((g, i) => ({ id: `t${i}`, name: `t${i}`, x: 0, y: 0, guard: g }));
    expect(exportSnoopyWithWarnings(n).warnings).toEqual(['The guard of "t0" uses an order of the colours of "Day", which Snoopy does not know: d < wed']);
  });

  it("keep the text of an expression that cannot be read, with a note", () => {
    const { net, warnings } = read(colouredNet({ out: "x -- y", declarations: ring("int", "1-4") }));
    expect(net.arcs[1].inscription).toBe("x -- y");
    expect(warnings.join()).toMatch(/inscription of an arc of "b", x -- y, could not be read: The operator "--" is not supported/);
  });
});

describe("reset and equal arcs of a coloured Snoopy file", () => {
  const sets = colourSets([["C", "enum", "r,g,b"]]);
  const xml = (kind: string, text: string) =>
    file(
      "Colored Extended Petri Net",
      { Place: [node(1, "p", attribute("Colorset", "C") + marking([["r", "2", ""], ["g", "1", ""]]))], Transition: [node(2, "t")] },
      { [kind]: [edge(1, 2, expression(text))] },
      { ...sets, ...variables([["x", "C", ""]]) },
    );
  it("act on the colours they name", () => {
    expect(after(read(xml("Reset Edge", "x")).net, "p")).toEqual(["2`r", "g", "g++2`r"]);
    expect(after(read(xml("Reset Edge", "all()")).net, "p")).toEqual([""]);
    // One firing: the place also holds a g, which the arc does not mention.
    expect(after(read(xml("Equal Edge", "2`r")).net, "p")).toHaveLength(1);
  });
  it("are written with them", () => {
    const inscription = (net: Net) => /name="ExpressionList"[\s\S]*?<colList_col nr="1"><!\[CDATA\[(.*?)\]\]>/.exec(exportSnoopyWithWarnings(net).xml)![1];
    const { net } = read(xml("Reset Edge", "x"));
    expect(inscription(net)).toBe("x");
    net.arcs[0].inscription = "";
    expect(inscription(net)).toBe("all()");
    expect(again(net).arcs[0].inscription).toBe("");
  });
});

describe("rates of a coloured Snoopy file", () => {
  const rates = (rows: string[][], labels = ["Predicate", "Main: Function"], activeCol = 0) =>
    colouredNet({
      netClass: "Colored Stochastic Petri Net",
      transition: "Stochastic Transition",
      declarations: { ...colourSets([["CS", "enum", "a-c", "", "0"]]), ...variables([["x", "CS", ""]]) },
    }).replace(/(<attribute name="Name"><!\[CDATA\[t\]\]><\/attribute>)/, `$1${list("FunctionList", labels, rows, activeCol)}`);
  it("may differ from colour to colour", () => {
    const { net, warnings } = read(rates([["x=a", "2*a_rate"], ["x<>a", "MassAction(1)"]]));
    expect(warnings).toEqual([]);
    expect(net.transitions[0].rate).toBe("when(x=a, 2*a_rate) + when(x<>a, MassAction(1))");
    const { xml, warnings: lost } = exportSnoopyWithWarnings(net);
    expect(lost).toEqual([]);
    expect(xml).toMatch(/<!\[CDATA\[x = a\]\]><\/colList_col>\s*<colList_col nr="1"><!\[CDATA\[2 \* a_rate\]\]>/);
    expect(read(xml).net.transitions[0].rate!.replace(/ /g, "")).toBe(net.transitions[0].rate!.replace(/ /g, ""));
  });
  it("come from the function set in use", () => {
    expect(read(rates([["true", "1", "7"]], ["Predicate", "Main: Function", "Second: Function"], 1)).net.transitions[0].rate).toBe("7");
  });
});

describe("rates of a Snoopy file", () => {
  const rate = (text: string) => list("FunctionList", ["Function set", "Function"], [["Main", text]]);
  const parameterised = (name: string, parameters: string, body: string) => meta(attribute("Name", name) + attribute("Parameter", parameters) + attribute("Body", body));
  const observer = (name: string, body: string) => meta(attribute("Name", name) + attribute("Type", "Place") + attribute("Body", body));
  /** A and two of B make C, with E as a catalyst. */
  const reaction = (text: string, metadata: Groups = {}) =>
    file(
      "Stochastic Petri Net",
      { Place: ["A", "B", "C", "E"].map((name, i) => node(i + 1, name, attribute("Marking", String(5 - i)))), Transition: [node(6, "t", rate(text))] },
      { Edge: [edge(1, 6), edge(2, 6, attribute("Multiplicity", "2")), edge(6, 3)], "Read Edge": [edge(4, 6)] },
      metadata,
    );
  const read1 = (text: string) => read(reaction(text)).net.transitions[0].rate;

  it.each([
    ["geq(A,1)*0.5", "(A >= 1) * 0.5"],
    ["LevelInterpretation(0.1,4)", "BioLevelInterpretation(0.1, 4)"],
    ["BinomialCoefficient(B,2)*0.1", "binomial(B, 2) * 0.1"],
    ["Multiplicity(B)", "2"],
    ["MichaelisMenten(1,2)", "MichaelisMenten(1, 2, A * B^2 * E)"],
    // Snoopy looks for + first and for > later.
    ["A > B + 1", "(A > B) + 1"],
    ["MassAction(0.1)", "MassAction(0.1)"],
  ])("%s", (text, want) => {
    expect(read1(text)).toBe(want);
    expect(compile(read(reaction(text)).net).problems).toEqual([]);
    // Nothing is lost on the way back.
    expect(again(again(read(reaction(text)).net))).toEqual(again(read(reaction(text)).net));
  });

  it("have their own words in functions and observers too", () => {
    const { net } = read(reaction("f(A)", { "Function Class": [parameterised("f", "x", "leq(x,3)*x")], "Oberserver Class": [observer("o", "BinomialCoefficient(A,2)")] }));
    expect(net.declarations.functions).toEqual([{ name: "f", params: ["x"], body: "(x <= 3) * x" }]);
    expect(net.declarations.observers).toEqual([{ name: "o", kind: "place", expression: "binomial(A, 2)" }]);
    const xml = exportSnoopyWithWarnings(net).xml;
    expect(xml).toContain("<![CDATA[leq(x, 3) * x]]>");
    expect(xml).toContain("<![CDATA[BinomialCoefficient(A, 2)]]>");
  });

  it("are written so that Snoopy reads what is meant", () => {
    const net = read(reaction("1")).net;
    const written = (r: string) => {
      net.transitions[0].rate = r;
      const { xml, warnings } = exportSnoopyWithWarnings(net);
      return [/"FunctionList"[\s\S]*?nr="1"><!\[CDATA\[(.*?)\]\]>/.exec(xml)![1], ...warnings];
    };
    expect(written("1e-7*A")).toEqual(["0.0000001 * A"]);
    expect(written("-A^2 + ln(B)")).toEqual(["(-(A^2)) + log(B)"]);
    expect(written("0.1*(A >= 1 and B > 2)")).toEqual(["0.1 * (geq(A, 1) & (B > 2))"]);
    expect(written("MichaelisMenten(1, 2, A)")).toEqual(["1 * A / (2 + A)"]);
    expect(written("when(A > 1, 2)")).toEqual(["when(A > 1, 2)", 'The rate of "t" uses when(), which Snoopy does not know: when(A > 1, 2)']);
  });

  it("only name places that are joined to the transition", () => {
    const net = read(reaction("0.1*A*C")).net;
    const back = again(net);
    expect(back.arcs.filter((a) => a.kind === "modifier").map((a) => back.places.find((p) => p.id === a.source)!.name)).toEqual(["C"]);
    expect(net.arcs.some((a) => a.kind === "modifier")).toBe(false);
    expect(again(back).arcs).toHaveLength(back.arcs.length);
  });
});

describe("read and inhibitor arcs", () => {
  function tested(arcs: [ArcKind, string][], constantsOf: [string, string][] = []): Net {
    const n = emptyNet("xpt", "n");
    n.places = [{ id: "p", name: "p", x: 0, y: 0, marking: "3" }, { id: "q", name: "q", x: 9, y: 0, marking: "" }];
    n.transitions = [{ id: "t", name: "t", x: 0, y: 0 }];
    n.arcs = [...arcs.map(([kind, inscription], i) => ({ id: `a${i}`, source: "p", target: "t", kind, inscription })), { id: "o", source: "t", target: "q", kind: "normal", inscription: "1" }];
    n.declarations.constants = constantsOf.map(([name, value]) => ({ name, value }));
    return n;
  }
  const kept = (net: Net) => again(net).arcs.filter((a) => a.kind !== "normal").map((a) => [a.kind, a.inscription]);

  it("of weight 0: an inhibitor arc without effect is left out, as it blocks the transition in Snoopy", () => {
    expect(kept(tested([["inhibitor", "0"], ["read", "0"]]))).toEqual([["read", "0"]]);
    expect(kept(tested([["inhibitor", "n - 1"]], [["n", "1"]]))).toEqual([]);
    const { net } = read(
      file(
        "Colored Extended Petri Net",
        { Place: [node(1, "p", marking([["1", "1", "()"]]) + attribute("Colorset", "C"))], Transition: [node(2, "t", guard(""))] },
        { "Inhibitor Edge": [edge(1, 2, list("ExpressionList", ["Inscription set", "Inscription"], [["Main", "0`1++1`2"]]))] },
        colourSets([["Dot", "dot", "dot", "", "0"], ["C", "int", "0-3", "", "0"]]),
      ),
    );
    expect(again(net).arcs).toHaveLength(1);
    net.arcs[0].inscription = "0`1";
    expect(again(net).arcs).toHaveLength(0);
  });

  it("between the same two nodes are one arc with the strictest weight, as Snoopy only looks at one", () => {
    expect(kept(tested([["read", "1"], ["read", "n"], ["inhibitor", "5"], ["inhibitor", "4"], ["read", "2"]], [["n", "3"]]))).toEqual([["read", "n"], ["inhibitor", "4"]]);
  });
});

describe("amounts in a coloured continuous net", () => {
  it("are read and written as real numbers", () => {
    const { net, warnings } = read(
      colouredNet({
        netClass: "Colored Continuous Petri Net",
        place: "Place, Continuous",
        transition: "Transition, Continuous",
        rows: [["1", "2.5", ""], ["2", "k/2", ""]],
        in: "c1`x",
        out: "(c1/2)`x",
        declarations: { ...colourSets([["CS", "int", "1-2", "", "0"]]), ...variables([["x", "CS", ""]]), ...constants([["k", "double", "0.5"], ["c1", "double", "0.001"]]) },
      }),
    );
    expect(warnings).toEqual([]);
    expect(start(net, "a")).toBe("2.5`1++0.25`2");
    expect(start(again(net), "a")).toBe("2.5`1++0.25`2");
    expect(after(net, "b")).toEqual(["0.0005`1", "0.0005`2"]);
  });
});

describe("other details of Snoopy files", () => {
  it("take w for infinity only if no constant has that name", () => {
    const timed = (metadata: Groups) =>
      file("Time Petri Net", { Place: [node(1, "a", attribute("Marking", "1"))], Transition: [node(3, "t", list("Interval", ["Interval List", "EFT", "LFT"], [["Main", "1", "w"]]))] }, { Edge: [edge(1, 3)] }, metadata);
    const endless = read(timed({})).net;
    expect(timedEnabled(timedInit(endless)).maxDelay).toBe(Infinity);
    const w = read(timed({ "Constant Class": [meta(attribute("Name", "w") + attribute("Type", "int") + list("ValueList", ["Value set", "Value"], [["Main", "7"]]))] })).net;
    expect(w.transitions[0].interval).toEqual(["1", "w"]);
    expect(timedEnabled(timedInit(w)).maxDelay).toBe(7);
    expect(exportTina(w)).toContain("tr t [1,7]");
    expect(exportTina(endless)).toContain("tr t [1,w[");
    expect(timedEnabled(timedInit(again(w))).maxDelay).toBe(7);
  });
  it("survive a damaged mark of an ambient net", () => {
    const xml = (mark: string) => file("Colored Petri Net", { Place: [node(1, "a", marking([]))] }, {}, { General: [meta(attribute("Name", "n") + attribute("Description", `[Donwinne ambient net: ${mark}]`))] });
    expect(read(xml('{"netClass":"apn","gluing":5,"complements":{"Dot":7}}')).net).toMatchObject({ netClass: "apn", declarations: { colourSets: [{ name: "Dot", type: "dot" }] } });
    expect(read(xml('{"netClass":"apn","gluing":["a"]}')).net.places[0].gluing).toBe(true);
  });
  it("keep a probability of failure as it is", () => {
    for (const probability of ["0.07", "0.29", "0.57", "0.0001"]) {
      const net = emptyNet("faultTree", "f");
      net.faultTree = { nodes: [{ id: "b", name: "b", x: 0, y: 0, type: "basic", probability }], edges: [] };
      const { xml } = exportSnoopyWithWarnings(net);
      expect(xml).not.toMatch(/\d{12}\]\]/);
      expect(again(net).faultTree!.nodes[0].probability).toBe(probability);
    }
  });
  it("write a computed whole number as a constant of the type int", () => {
    const net = emptyNet("coloured", "c");
    net.declarations.constants = [
      { name: "N", value: "4" },
      { name: "M", value: "2 * N - 1" },
      { name: "h", value: "N / 2" },
      { name: "loop", value: "loop + 1" },
    ];
    const types = [...exportSnoopyWithWarnings(net).xml.matchAll(/<attribute name="Type"[^>]*>\s*<!\[CDATA\[(\w+)\]\]>/g)].map((m) => m[1]);
    expect(types).toEqual(["int", "int", "double", "double"]);
  });
  it("read a large file in a reasonable time", () => {
    const n = 4000;
    const places = Array.from({ length: n }, (_, i) => node(i + 1, `p${i}`, attribute("Marking", "1")));
    const transitions = Array.from({ length: n }, (_, i) => node(n + i + 1, `t${i}`));
    const edges = Array.from({ length: n }, (_, i) => edge(i + 1, n + i + 1));
    const xml = file("Petri Net", { Place: places, Transition: transitions }, { Edge: edges });
    const t0 = performance.now();
    const { net } = read(xml);
    expect(net.arcs).toHaveLength(n);
    exportSnoopyWithWarnings(net);
    expect(performance.now() - t0).toBeLessThan(8000);
  }, 60_000);
});
