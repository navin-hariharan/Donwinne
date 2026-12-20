// The Production and Experimental editions (Help > Edition): which net classes each offers. Both are
// the same build, with one release and one update channel; the edition only changes the features shown.
import { describe, expect, it } from "vitest";
import type { NetClass } from "@pns/core";
import { PRODUCTION_CLASSES, classInEdition } from "../../packages/editor/src/edition";

describe("net classes per edition", () => {
  it("Production offers the Petri net, time-and-rates and ambient classes, Experimental everything", () => {
    expect([...PRODUCTION_CLASSES].sort()).toEqual(["apn", "coloured", "continuous", "hybrid", "pt", "stochastic", "tapn", "timed", "xpt"]);
    const hidden: NetClass[] = ["colouredStochastic", "fuzzyHybrid", "modulo", "music", "freestyle", "faultTree", "extendedFaultTree"];
    for (const c of hidden) {
      expect(classInEdition(c, "production"), c).toBe(false);
      expect(classInEdition(c, "experimental"), c).toBe(true);
    }
    for (const c of PRODUCTION_CLASSES) expect(classInEdition(c, "production"), c).toBe(true);
  });
});
