// Opening, saving and exporting: what the user is told, what files are called, and what is in the pictures.
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DOMParser } from "@xmldom/xmldom";
import { ArcKind, Net, emptyNet } from "@pns/core";
import * as io from "@pns/io";
import { EXPORT_FORMATS, cmdExport, cmdImport, cmdOpen, cmdSave, exportProblem, fileNameFor, importAny, netTikz, openFile, openText } from "../src/fileOps";
import { DesktopBridge } from "../src/platform";
import { addPlace, loadNet, startSimulation, stopSimulation, updateNet, useStore } from "../src/store";

const state = useStore.getState;

/** A net of the class with one transition between two places. */
function sample(netClass: Net["netClass"] = "pt"): Net {
  const net = emptyNet(netClass, "sample");
  net.places = [
    { id: "p_1", name: "in", x: 0, y: 0, marking: "3" },
    { id: "p1", name: "out", x: 200, y: 0, marking: "" },
  ];
  net.transitions = [{ id: "t1", name: "go", x: 100, y: 0 }];
  net.arcs = [
    { id: "a1", source: "p_1", target: "t1", inscription: "2", kind: "normal" },
    { id: "a2", source: "t1", target: "p1", inscription: "1", kind: "normal" },
  ];
  return net;
}

/** Pretend to run in the desktop app, with these answers from its shell. */
function inDesktop(shell: Partial<DesktopBridge>) {
  (globalThis as { window?: unknown }).window = { pnsDesktop: shell, confirm: () => true };
}

beforeAll(() => {
  (globalThis as { DOMParser?: unknown }).DOMParser ??= DOMParser;
});
beforeEach(() => {
  loadNet(sample(), null);
  useStore.setState({ toast: null, notes: null, dialog: null, edition: "experimental" });
});
afterEach(() => {
  stopSimulation();
  delete (globalThis as { window?: unknown }).window;
});

describe("opening", () => {
  const snoopy = () => {
    const net = sample();
    net.places[0].name = "Größe";
    return io.exportSnoopy(net);
  };

  it("reads the letters of a file as the file says", async () => {
    const latin = snoopy().replace(/encoding="[^"]*"/, 'encoding="ISO-8859-1"');
    await openFile(new File([Buffer.from(latin, "latin1")], "old.spped"));
    expect(state().net.places[0].name).toBe("Größe");
    await openFile(new File([`\uFEFF${io.serializeNet(sample())}`], "marked.pns.json"));
    expect(state().fileName).toBe("marked.pns.json");
  });

  it("tells the format of a file with a long preface", () => {
    const comments = Array.from({ length: 60 }, (_, i) => `<!-- line ${i} -->`).join("\n");
    for (const preface of [comments, `<!DOCTYPE x>${comments}`]) {
      const behind = (xml: string) => xml.replace(/^<\?xml[^>]*\?>/, (declaration) => `${declaration}\n${preface}`);
      expect(importAny(behind(io.exportPnml(sample())), "x.pnml").net.places).toHaveLength(2);
      expect(importAny(behind(snoopy()), "x.spped").net.places[0].name).toBe("Größe");
    }
  });

  it("says why a file cannot be read", async () => {
    const lost = new File([], "gone.pnml");
    lost.arrayBuffer = () => Promise.reject(new Error("The file is gone"));
    await openFile(lost);
    expect(state().toast).toMatchObject({ kind: "error", text: "Could not read gone.pnml: The file is gone" });
    inDesktop({ openFile: () => Promise.reject(new Error("Error invoking remote method 'pns:open-file': Error: EACCES: permission denied, open 'x.pn'")) });
    for (const open of [cmdOpen, cmdImport]) {
      useStore.setState({ toast: null });
      await open();
      expect(state().toast).toMatchObject({ kind: "error", text: "Could not open the file: EACCES: permission denied, open 'x.pn'" });
    }
  });

  it("shows every remark of an import", () => {
    openText("spn [x] {\nconstants:\nvaluesets[A:B]\nmarking:\nint N = [1:2];\nplaces:\nP = N;\ntransitions:\nt {rev} : : [P + 1] : 1;\n}", "x.andl");
    const { toast } = state();
    if (toast?.onClick) {
      toast.onClick();
      expect(state().dialog).toBe("notes");
      expect(state().notes?.title).toBe("Remarks on x.andl");
      expect(state().notes!.items.length).toBeGreaterThan(1);
    } else expect.unreachable(`No list of remarks: ${toast?.text}`);
  });
});

describe("saving", () => {
  it("shows an error and keeps the changes marked as unsaved", async () => {
    addPlace(0, 100);
    inDesktop({ saveFile: () => Promise.reject(new Error("Error invoking remote method 'pns:save-file': Error: ENOSPC: no space left on device, write")) });
    await cmdSave();
    expect(state().toast).toMatchObject({ kind: "error", text: "Could not save: ENOSPC: no space left on device, write" });
    expect(state().dirty).toBe(true);
  });

  it("notices a change made while the file is written", async () => {
    inDesktop({
      saveFile: async () => {
        addPlace(0, 100);
        return { path: "/x/a.pns.json", name: "a.pns.json" };
      },
    });
    addPlace(0, 200);
    await cmdSave();
    expect(state()).toMatchObject({ fileName: "a.pns.json", filePath: "/x/a.pns.json", dirty: true });
    inDesktop({ saveFile: async (path) => ({ path: path!, name: "a.pns.json" }) });
    await cmdSave();
    expect(state()).toMatchObject({ filePath: "/x/a.pns.json", dirty: false });
  });

  it("does not take a model opened meanwhile for the one that was saved", async () => {
    inDesktop({
      saveFile: async () => {
        loadNet(sample("xpt"), null);
        return { path: "/x/a.pns.json", name: "a.pns.json" };
      },
    });
    await cmdSave();
    expect(state()).toMatchObject({ filePath: null, fileName: null });
  });
});

describe("file names", () => {
  it("are ones that every system takes", () => {
    expect(fileNameFor("a/b\\c: \"d\" <e>|f?*", ".pnml")).toBe("a-b-c- -d- -e-f.pnml");
    expect(fileNameFor("..\u0007.. .", ".pnml")).toBe("net.pnml");
    expect(fileNameFor(undefined, "-crg.svg", "apn")).toBe("apn-crg.svg");
    expect(fileNameFor("x".repeat(400), ".net")).toHaveLength(104);
    expect(fileNameFor("Größe 2.0", ".net")).toBe("Größe 2.0.net");
  });

  it("follow the file of the model, or else its name", async () => {
    const names: string[] = [];
    inDesktop({
      exportFile: async (name) => {
        names.push(name);
        return true;
      },
    });
    updateNet({ name: "Line 1/2" });
    await cmdExport("pnml");
    loadNet(sample(), "plant v1.2.pns.json");
    await cmdExport("lola");
    expect(names).toEqual(["Line 1-2.pnml", "plant v1.2.lola"]);
  });
});

describe("exporting", () => {
  const coloured = () => {
    const net = sample("stochastic");
    net.places[1].capacity = 4;
    net.transitions[0] = { ...net.transitions[0], kind: "stochastic", rate: "MassAction(1)" };
    return net;
  };

  it("tells what a file does not hold, once it is written", async () => {
    loadNet(coloured(), null);
    const warnings: string[] = [];
    io.exportLola(state().net, (w) => warnings.push(w));
    expect(warnings).toHaveLength(1);
    inDesktop({ exportFile: async () => false });
    await cmdExport("lola");
    expect(state().toast).toBeNull();
    inDesktop({ exportFile: async () => true });
    await cmdExport("lola");
    expect(state().toast?.text).toBe(`Exported sample.lola. ${warnings[0]}`);
  });

  it("passes on the remarks of every format", () => {
    const heard = (id: string, net: Net) => {
      const notes: string[] = [];
      void EXPORT_FORMATS.find((f) => f.id === id)!.run(net, (n) => notes.push(n));
      return notes.join("\n");
    };
    for (const id of ["lola", "tina", "ina", "prod", "maria", "pep"]) expect(heard(id, coloured()), id).toMatch(/no rates/);
    const growing = coloured();
    growing.arcs[0] = { ...growing.arcs[0], source: "t1", target: "p_1" };
    expect(heard("prism", growing)).toMatch(/Those without a capacity hold at most 100 tokens/);
    const timed = sample("timed");
    timed.transitions[0].interval = ["1", "2"];
    for (const id of ["lola", "ina"]) expect(heard(id, timed), id).toMatch(/no firing intervals/);
  });

  it("shows the reason when a file cannot be written", async () => {
    inDesktop({ exportFile: () => Promise.reject(new Error("Error invoking remote method 'pns:export-file': Error: EROFS: read-only file system")) });
    await cmdExport("pnml");
    expect(state().toast).toMatchObject({ kind: "error", text: "Could not export PNML: EROFS: read-only file system" });
  });

  it("does not try every format on a very large net", () => {
    const net = sample("xpt");
    net.arcs[0].kind = "inhibitor";
    expect(exportProblem("lola", net)).toMatch(/inhibitor/);
    const large = { ...net, places: Array.from({ length: 6000 }, (_, i) => ({ ...net.places[0], id: `q${i}`, name: `q${i}` })) };
    expect(exportProblem("lola", large)).toBeNull();
  });
});

describe("a picture of the net", () => {
  const svg = (net: Net) => EXPORT_FORMATS.find((f) => f.id === "svg")!.run(net, () => undefined) as string;
  const texts = (picture: string) => [...picture.matchAll(/<text[^>]*>([^<]*)<\/text>/g)].map((m) => m[1]);

  it("shows amounts in the continuous places, also behind copies of a logical place", () => {
    const net = sample("hybrid");
    net.places = [
      { id: "l1", name: "L", x: 0, y: 0, marking: "2", logical: true },
      { id: "l2", name: "L", x: 100, y: 0, marking: "2", logical: true },
      { id: "c", name: "C", x: 200, y: 0, marking: "3", continuous: true },
      { id: "d", name: "D", x: 300, y: 0, marking: "4" },
    ];
    net.arcs = [];
    expect(texts(svg(net))).toEqual(expect.arrayContaining(["3"]));
    expect(texts(svg(net))).not.toContain("4"); // Four dots.
  });

  it("shows the value of a marking that is an expression", () => {
    const net = sample();
    net.declarations.constants = [{ name: "N", value: "12" }];
    net.places[0].marking = "2 * N";
    expect(texts(svg(net))).toContain("24");
    expect(netTikz(net)).toContain("{\\small 24}");
  });

  it("can be read by other programs whatever the names contain", () => {
    const net = sample();
    net.places[0].name = "a\u0000b\u001f<c>\uffff";
    const picture = svg(net);
    expect(texts(picture)).toContain("ab&lt;c&gt;");
    // eslint-disable-next-line no-control-regex
    expect(picture).not.toMatch(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\uffff]/);
  });

  it("names the colours of reset and modifier arcs, which have no weight", () => {
    const net = sample("colouredStochastic");
    net.declarations.colourSets.push({ name: "C", type: "enum", values: ["red", "blue"] });
    for (const p of net.places) Object.assign(p, { colourSet: "C", marking: "" });
    net.arcs = (["reset", "modifier"] as ArcKind[]).map((kind) => ({ id: kind, source: "p1", target: "t1", kind, inscription: kind === "reset" ? "red" : "blue" }));
    expect(texts(svg(net))).toEqual(expect.arrayContaining(["red", "blue"]));
    expect(netTikz(net)).toMatch(/\{red\}[^]*\{blue\}/);
    const plain = sample("stochastic");
    plain.arcs = net.arcs.map((a) => ({ ...a, inscription: "7" }));
    expect(texts(svg(plain))).not.toContain("7");
    expect(netTikz(plain)).not.toContain("{7}");
  });
});

describe("a picture for LaTeX", () => {
  /** The names of the nodes by their label, and the arcs between them. */
  function read(tex: string) {
    const nodes = new Map([...tex.matchAll(/\\node\[(?:place|transition).*?label=(?:below|above):\{(.*?)\}[,\]].*?\((\w+)\) at/g)].map((m) => [m[2], m[1]]));
    const arcs = [...tex.matchAll(/\\draw\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\] \((\w+)\).*\((\w+)\);/g)].map((m) => ({ head: m[1], from: nodes.get(m[2]), to: nodes.get(m[3]) }));
    return { nodes, arcs };
  }

  it("joins the right nodes", () => {
    const { nodes, arcs } = read(netTikz(sample()));
    expect(nodes.size).toBe(3);
    expect(arcs.map((a) => `${a.from} -> ${a.to}`)).toEqual(["in -> go", "go -> out"]);
  });

  it("draws every kind of arc with its own end", () => {
    const net = sample("stochastic");
    net.arcs = (["normal", "read", "inhibitor", "reset", "equal", "modifier"] as ArcKind[]).map((kind) => ({ id: kind, source: "p1", target: "t1", kind, inscription: "2" }));
    const heads = read(netTikz(net)).arcs.map((a) => a.head);
    expect(heads).toHaveLength(6);
    expect(new Set(heads).size).toBe(6);
  });

  it("writes letters that mean something to TeX as letters", () => {
    const net = sample();
    net.places[0].name = "50% of a_b & {c} #1 $x ^2 ~y \\z <1> |`--";
    expect(netTikz(net)).toContain("50\\% of a\\_b \\& \\{c\\} \\#1 \\$x \\textasciicircum{}2 \\textasciitilde{}y \\textbackslash{}z \\textless{}1\\textgreater{} \\textbar{}\\`{}-{}-");
  });

  it("shows five tokens as dots and more as a number, now or at the start", () => {
    const net = sample();
    net.places[0].marking = "5";
    net.places[1].marking = "12";
    loadNet(net, null);
    expect(netTikz(net)).toMatch(/tokens=5, label=below:\{in\}/);
    expect(netTikz(net)).toMatch(/label=below:\{out\}\] \(p2\) at \([^)]*\) \{\\small 12\}/);
    startSimulation();
    const { sim } = state();
    const M = [...sim[0].marking];
    M.reverse();
    useStore.setState({ sim: [{ ...sim[0], marking: M }] });
    expect(netTikz(net)).toMatch(/tokens=5, label=below:\{out\}/);
  });

  it("holds the tokens, sets and arcs of a coloured net", () => {
    const net = sample("coloured");
    net.declarations.colourSets.push({ name: "C", type: "enum", values: ["a", "b"] });
    net.places[0] = { ...net.places[0], colourSet: "C", marking: "2`a ++ b" };
    const tex = netTikz(net);
    expect(tex).toContain("above right:{2\\`{}a ++ b}");
    expect(tex).toContain("above left:{C}");
  });

  it("starts at the corner of the drawing and never grows beyond what TeX can hold", () => {
    const net = sample();
    for (const n of [...net.places, ...net.transitions]) n.x += 40_000;
    const across = (tex: string) => [...tex.matchAll(/at \(([\d.]+), ([\d.]+)\)/g)].map((m) => Number(m[1]));
    expect(Math.max(...across(netTikz(net)))).toBeLessThan(10);
    net.places[1].x = 900_000;
    expect(Math.max(...across(netTikz(net)))).toBeLessThan(201);
  });

  it("draws fault trees with their gates, notes and colours", () => {
    const net = emptyNet("faultTree", "x");
    net.faultTree = {
      nodes: [
        { id: "a.1", name: "Fails", type: "top", x: 0, y: 0 },
        { id: "a1", name: "G", type: "kofn", k: 2, x: 0, y: 80 },
        ...[0, 1, 2].map((i) => ({ id: `b${i}`, name: `e${i}`, type: "basic" as const, x: 80 * i, y: 160, probability: "0.1", color: i ? undefined : "#f00" })),
      ],
      edges: [{ id: "e", source: "a1", target: "a.1" }, ...[0, 1, 2].map((i) => ({ id: `e${i}`, source: `b${i}`, target: "a1" }))],
    };
    net.notes = [{ id: "n", x: 0, y: 200, text: "two\nlines" }];
    const tex = netTikz(net);
    expect(tex).toContain("{\\scriptsize 2/3}");
    expect(tex).toContain("fill={rgb,255:red,255;green,0;blue,0}");
    expect(tex).toContain("{two\\\\lines}");
    expect([...tex.matchAll(/\\draw/g)]).toHaveLength(4);
  });
});
