/**
 * The text of a model file. Most are written in UTF-8, but XML says in its first line how its letters
 * are written, and some tools for Petri nets still use ISO-8859-1 there. A mark at the start decides
 * before that, and is no part of the text.
 */
export function decodeText(bytes: Uint8Array): string {
  for (const encoding of [marked(bytes) ?? declared(bytes) ?? "utf-8", "utf-8"]) {
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(bytes);
    } catch {
      // The file is written in another way than it says, or in one that nobody knows.
    }
  }
  return new TextDecoder("windows-1252").decode(bytes); // Every byte is a letter here.
}

/** The encoding that the first bytes show: a byte order mark, or the "<" of XML in two bytes. */
function marked([a, b, c]: Uint8Array): string | undefined {
  if (a === 0xef && b === 0xbb && c === 0xbf) return "utf-8";
  if ((a === 0xff && b === 0xfe) || (a === 0x3c && b === 0)) return "utf-16le";
  if ((a === 0xfe && b === 0xff) || (a === 0 && b === 0x3c)) return "utf-16be";
  return undefined;
}

/** The encoding that an XML declaration names. */
function declared(bytes: Uint8Array): string | undefined {
  const start = String.fromCharCode(...bytes.subarray(0, 200));
  const encoding = /^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([\w.:-]+)["']/.exec(start)?.[1];
  // Whoever can read this line byte by byte does not have a file in UTF-16.
  return encoding && !/^(utf-?16|ucs)/i.test(encoding) ? encoding : undefined;
}
