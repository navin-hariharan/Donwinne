import { describe, expect, it } from "vitest";
import { decodeText } from "@pns/io";

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const utf16 = (text: string, little: boolean) => [...text].flatMap((c) => (little ? [c.charCodeAt(0) & 255, c.charCodeAt(0) >> 8] : [c.charCodeAt(0) >> 8, c.charCodeAt(0) & 255]));

describe("the letters of a model file", () => {
  it("are UTF-8 unless something else is said", () => {
    expect(decodeText(new TextEncoder().encode('{"name":"Tür → 門"}'))).toBe('{"name":"Tür → 門"}');
    expect(decodeText(new Uint8Array())).toBe("");
  });

  it("are read as the XML declaration says", () => {
    const text = '<?xml version="1.0" encoding="iso-8859-1"?>\n<pnml><text>Tür für zwölf</text></pnml>';
    expect(decodeText(bytes(text))).toBe(text);
    const single = "<?xml version='1.0' encoding='windows-1251'?><a>";
    expect(decodeText(bytes(single, [0xcf, 0xf0, 0xe8], "</a>"))).toBe(`${single}При</a>`);
  });

  it("may start with a mark, which is no part of the text", () => {
    expect(decodeText(bytes([0xef, 0xbb, 0xbf], "{}"))).toBe("{}");
    const xml = '<?xml version="1.0" encoding="UTF-16"?><a>Tür</a>';
    expect(decodeText(new Uint8Array([0xff, 0xfe, ...utf16(xml, true)]))).toBe(xml);
    expect(decodeText(new Uint8Array([0xfe, 0xff, ...utf16(xml, false)]))).toBe(xml);
    expect(decodeText(new Uint8Array(utf16(xml, true)))).toBe(xml);
    // The mark says how the file is written, whatever its first line claims.
    expect(decodeText(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('<?xml version="1.0" encoding="iso-8859-1"?><a>Tür</a>')]))).toContain("Tür");
  });

  it("are read in spite of a wrong or an unknown declaration", () => {
    const utf8 = (encoding: string) => new TextEncoder().encode(`<?xml version="1.0" encoding="${encoding}"?><a>Tür</a>`);
    for (const encoding of ["UTF-16", "no-such-thing", "UTF8"]) expect(decodeText(utf8(encoding))).toContain("Tür");
    expect(decodeText(bytes('<?xml version="1.0" encoding="UTF-8"?><a>Tür</a>'))).toContain("Tür");
    expect(decodeText(bytes("pn [Tür] {}"))).toBe("pn [Tür] {}");
  });
});
