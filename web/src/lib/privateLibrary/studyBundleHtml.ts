// ===========================================================================
// The small HTML a study page stores in its stems, choices and explanations,
// read into AXOM's ordered question blocks.
//
// Pure text work: no DOM, no network, no script. Only a known tag is a tag;
// "<140 mg/dL" and "TSH < 0.1" stay text. Formatting AXOM keeps (bold,
// italics, sub- and superscript) survives in a rich text block and in a table's
// cells; other markup keeps its words and loses its tags, and a line break keeps
// the words on each side apart. A formula, drawing, embedded page, picture or
// struck-through words that AXOM cannot show hold the question. A comment ends
// where a browser ends it; markup that never ends, such as a comment or script,
// hides the rest as a browser does and holds the question when words were
// there. One line of plain text writes a sub- or superscript so its meaning
// stays: 10³, never 103. Tables become table blocks and list items become
// numbered or bulleted lines, in the order the page shows them.
// A table is laid out the way a browser lays it out: a cell that spans rows or
// columns stays one merged cell, and every value keeps its row and column.
// Tags are split where a browser splits them. A table AXOM cannot be sure of
// holds its question for a person to compare with the page.
// ===========================================================================
import type { QuestionBlock, TableBlock, TableMerge } from "../question-content/blocks";

const KEPT_INLINE = new Set(["b", "strong", "i", "em", "u", "sub", "sup"]);
const DROPPED_INLINE = new Set(["span", "a", "font", "small", "big", "mark", "abbr", "code", "s", "del", "ins", "label", "cite", "q", "time", "img", "kbd", "var", "wbr", "nobr", "center"]);
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "blockquote", "pre", "figure", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd"]);
const LIST = new Set(["ul", "ol"]);
const TABLE_PARTS = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col"]);
const IGNORED_CONTENT = new Set(["script", "style", "template", "noscript", "svg", "math", "iframe", "object"]);
/** Left out like script, but a page shows these: a formula, a drawing or another page. */
const SHOWN_ON_PAGE = new Set(["svg", "math", "iframe", "object"]);
/** A picture, or words struck through: dropping the tag changes what the words say. */
const UNSHOWN_INLINE = new Set(["img", "s", "del"]);
/** Read as a page with scripts on reads them: raw text up to their own end tag, so a "<" inside starts no tag. */
const RAW_TEXT = new Set(["script", "style", "iframe", "noscript"]);
/** Tags that start a new line on a page: inside a cell or caption their words stay apart. */
const CELL_BREAK = new Set([...BLOCK, ...LIST, "li", "hr", "br"]);
const KNOWN = new Set([...KEPT_INLINE, ...DROPPED_INLINE, ...BLOCK, ...LIST, ...TABLE_PARTS, ...IGNORED_CONTENT, "br", "hr", "li"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", deg: "°", plusmn: "±", times: "×", divide: "÷",
  micro: "µ", middot: "·", bull: "•", le: "≤", ge: "≥", ne: "≠", asymp: "≈", rarr: "→", larr: "←",
  uarr: "↑", darr: "↓", harr: "↔", alpha: "α", beta: "β", gamma: "γ", delta: "δ", epsilon: "ε",
  kappa: "κ", lambda: "λ", mu: "μ", pi: "π", sigma: "σ", tau: "τ", omega: "ω", Delta: "Δ", sup2: "²", sup3: "³",
  frac12: "½", frac14: "¼", frac34: "¾", prime: "′", Prime: "″", copy: "©", reg: "®", trade: "™", shy: "",
};

/** Decode the character references a source page uses. An unknown name stays as written. */
export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,10});/gi, (match, name: string) => {
    if (name[0] === "#") {
      const code = name[1] === "x" || name[1] === "X" ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
      return Number.isSafeInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff)
        ? String.fromCodePoint(code) : match;
    }
    return NAMED_ENTITIES[name] ?? match;
  });
}

const escapeRich = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The formatting open in some text, each tag at most once: a tag inside itself
 * changes nothing a reader sees, so it only counts, and what is reopened after
 * a block boundary stays a handful of tags however the page repeats them.
 */
class OpenFormatting {
  private open: string[] = [];
  private repeated = new Map<string, number>();

  get names(): readonly string[] { return this.open; }

  /** The markup that opens `name`, or nothing when it is already open. */
  opening(name: string): string {
    if (this.open.includes(name)) {
      this.repeated.set(name, (this.repeated.get(name) ?? 0) + 1);
      return "";
    }
    this.open.push(name);
    return `<${name}>`;
  }

  /** The markup that closes `name` and, in order, what was opened after it, so the markup stays balanced. */
  closing(name: string): string {
    const repeated = this.repeated.get(name) ?? 0;
    if (repeated) {
      this.repeated.set(name, repeated - 1);
      return "";
    }
    const at = this.open.lastIndexOf(name);
    if (at === -1) return "";
    const closed = this.open.splice(at).reverse();
    for (const tag of closed) this.repeated.delete(tag);
    return closed.map(tag => `</${tag}>`).join("");
  }
}

/** Formatting that holds nothing carries nothing: removed in one pass, so <b><i></i></b> leaves nothing. */
function dropEmptyFormatting(html: string): string {
  const kept: string[] = [];
  for (const part of html.split(/(<\/?(?:b|i|u|sub|sup)>)/)) {
    if (!part) continue;
    if (part.startsWith("</") && kept.at(-1) === part.replace("/", "")) kept.pop();
    else kept.push(part);
  }
  return kept.join("");
}

/** Raised and lowered characters fonts draw. A sub- or superscript made only of these is written with them. */
const RAISED = new Map(Object.entries({
  0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾", "/": "/", n: "ⁿ", i: "ⁱ",
}));
const LOWERED = new Map(Object.entries({
  0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉", "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎", "/": "/",
}));

/**
 * A sub- or superscript in one line of plain text, where formatting cannot go,
 * written so its meaning stays. Digits, signs and brackets become raised or
 * lowered characters: 10<sup>3</sup> is 10³ and H<sub>2</sub>O is H₂O, never 103
 * or H2O. A superscript with other characters is marked, as e^(-kt). What reads
 * the same either way stays as written: an ordinal after a number (2nd), a mark
 * such as ®, and a subscript of letters (Vmax), unless it would run a digit
 * into the number before it, as 5_(2a).
 */
function shiftedText(value: string, tag: "sub" | "sup", before: string): string {
  const words = value.replace(/\s+/g, " ").trim();
  if (!words) return "";
  const shifted = tag === "sup" ? RAISED : LOWERED;
  if ([...words].every(character => shifted.has(character))) return [...words].map(character => shifted.get(character)).join("");
  const afterDigit = /\d$/.test(before);
  if (tag === "sub") return afterDigit && /^[\d+\-−=]/.test(words) ? `_(${words})` : words;
  if (!/[\p{L}\p{N}]/u.test(words) || (afterDigit && /^(?:st|nd|rd|th)$/i.test(words))) return words;
  return `^(${words})`;
}

/** Rich text as plain text: formatting dropped, sub- and superscripts as `shiftedText` writes them, a line break as a new line. */
function richTextAsPlain(html: string): string {
  let plain = "";
  let shifted: { tag: "sub" | "sup"; depth: number; words: string } | undefined;
  for (const part of html.split(/(<\/?(?:b|i|u|sub|sup)>|<br>)/)) {
    const tag = /^<(\/?)(b|i|u|sub|sup|br)>$/.exec(part);
    if (!tag) {
      const words = decodeEntities(part);
      if (shifted) shifted.words += words;
      else plain += words;
      continue;
    }
    const [, closing, name] = tag;
    if (name === "br") {
      if (shifted) shifted.words += " ";
      else plain += "\n";
    } else if ((name === "sub" || name === "sup") && (!shifted || shifted.tag === name)) {
      if (!shifted) {
        if (!closing) shifted = { tag: name, depth: 1, words: "" };
      } else if ((shifted.depth += closing ? -1 : 1) === 0) {
        plain += shiftedText(shifted.words, shifted.tag, plain);
        shifted = undefined;
      }
    }
  }
  return shifted ? plain + shiftedText(shifted.words, shifted.tag, plain) : plain;
}

/** The words of a table cell or caption, plain and as rich text that keeps the formatting AXOM keeps, balanced. */
class RichRun {
  private plain = "";
  private html = "";
  private readonly formatting = new OpenFormatting();

  add(words: string): void {
    this.plain += words;
    this.html += escapeRich(words);
  }

  inline(name: string, closing: boolean): void {
    this.html += closing ? this.formatting.closing(name) : this.formatting.opening(name);
  }

  /** The words with tidy spaces, written as one line of plain text would, and the rich text when it keeps any formatting. */
  finish(): { text: string; html?: string } {
    if (!this.plain.trim()) return { text: "" };
    // A browser closes formatting where its cell ends.
    const open = [...this.formatting.names].reverse().map(tag => `</${tag}>`).join("");
    const html = dropEmptyFormatting(`${this.html}${open}`.replace(/ {2,}/g, " ").trim());
    if (!/<(?:b|i|u|sub|sup)>/.test(html)) return { text: this.plain.replace(/ {2,}/g, " ").trim() };
    return { text: richTextAsPlain(html).replace(/ {2,}/g, " ").trim(), html };
  }
}

interface Token { kind: "text"; text: string }
/**
 * Only a table cell keeps its attributes: its spans are the only ones AXOM
 * reads. `words` marks a script, style, embedded page or noscript whose raw
 * text is more than spaces.
 */
interface TagToken { kind: "tag"; name: string; closing: boolean; attributes?: ReadonlyMap<string, string>; words?: boolean }
type Piece = Token | TagToken;

/** The spaces a browser splits a tag at. */
function isHtmlSpace(character: string | undefined): boolean {
  return character === " " || character === "\t" || character === "\n" || character === "\f" || character === "\r";
}

/**
 * A tag as a browser reads one. Its name runs to a space, "/" or ">". An
 * attribute name runs to a space, "/", ">" or "=", quotes included, and a quote
 * opens a value only right after "=": a ">" inside such a value is part of it,
 * and a ">" anywhere else ends the tag. One difference: a "<" outside a quoted
 * value ends the attempt, where a browser would keep it in a name or value, so
 * a run of text that never closes a tag costs one pass, not one per "<". Such a
 * tag is left as text and, when it is a table's, holds its question. Every part
 * matches in one way only, so a failed attempt is never searched again.
 */
const SPACE = String.raw`[\t\n\f\r ]`;
const ATTRIBUTE_NAME = String.raw`[^\t\n\f\r /<>][^\t\n\f\r /<>=]*(?=[\t\n\f\r /<>=]|$)`;
const ATTRIBUTE_VALUE = String.raw`"[^"]*"|'[^']*'|[^\t\n\f\r <>"'][^\t\n\f\r <>]*(?=[\t\n\f\r <>]|$)|(?=>)`;
const ATTRIBUTES = String.raw`(?:[\t\n\f\r /]|${ATTRIBUTE_NAME}(?:${SPACE}*=${SPACE}*(?:${ATTRIBUTE_VALUE})|(?!${SPACE}*=)))*`;
const MARKUP = new RegExp(String.raw`<!--|<(\/?)([a-zA-Z][^\t\n\f\r /<>]*)(?=[\t\n\f\r />])(${ATTRIBUTES})>`, "g");

/**
 * The attributes of a tag as a browser reads them, from the text after its
 * name: the first of a name wins, and character references stay as written.
 */
function readAttributes(rest: string): Map<string, string> {
  const attributes = new Map<string, string>();
  let at = 0;
  const skipSpaces = () => { while (isHtmlSpace(rest[at])) at += 1; };
  while (at < rest.length) {
    if (isHtmlSpace(rest[at]) || rest[at] === "/") { at += 1; continue; }
    const nameStart = at;
    at += 1; // A name may start with "=".
    while (at < rest.length && !isHtmlSpace(rest[at]) && rest[at] !== "/" && rest[at] !== ">" && rest[at] !== "=") at += 1;
    const name = rest.slice(nameStart, at).replace(/[A-Z]/g, letter => letter.toLowerCase());
    skipSpaces();
    let value = "";
    if (rest[at] === "=") {
      at += 1;
      skipSpaces();
      const quote = rest[at];
      if (quote === "\"" || quote === "'") {
        const close = rest.indexOf(quote, at + 1);
        value = rest.slice(at + 1, close === -1 ? rest.length : close);
        at = close === -1 ? rest.length : close + 1;
      } else {
        const valueStart = at;
        while (at < rest.length && !isHtmlSpace(rest[at]) && rest[at] !== ">") at += 1;
        value = rest.slice(valueStart, at);
      }
    }
    if (!attributes.has(name)) attributes.set(name, value);
  }
  return attributes;
}

/** Whether `</name` and then a space, "/" or ">" starts at `at`, in any letter case: the end tag raw text ends at. */
function endTagAt(html: string, at: number, name: string): boolean {
  if (html[at] !== "<" || html[at + 1] !== "/" || html.slice(at + 2, at + 2 + name.length).toLowerCase() !== name) return false;
  const after = html[at + 2 + name.length];
  return isHtmlSpace(after) || after === "/" || after === ">";
}

/** Where the raw text of a style, embedded page or noscript that starts at `from` ends: its first end tag, or -1 when it never ends. */
function rawTextEnd(html: string, from: number, name: string): number {
  for (let at = html.indexOf("</", from); at !== -1; at = html.indexOf("</", at + 1)) if (endTagAt(html, at, name)) return at;
  return -1;
}

/**
 * Where a comment whose text starts at `from`, just after its "<!--", ends as
 * a browser's comment states read it: at once for "<!-->" and "<!--->",
 * otherwise just after the first "-->" or "--!>". Returns -1 when it never ends.
 */
function commentEnd(html: string, from: number): number {
  if (html[from] === ">") return from + 1;
  if (html[from] === "-" && html[from + 1] === ">") return from + 2;
  const close = /--!?>/g;
  close.lastIndex = from;
  return close.exec(html) ? close.lastIndex : -1;
}

/** The letters from `at` on, and where they stop. */
function lettersAt(html: string, at: number): { word: string; end: number } {
  let end = at;
  while (end < html.length && /[A-Za-z]/.test(html[end])) end += 1;
  return { word: html.slice(at, end).toLowerCase(), end };
}

/**
 * Where a script's raw text that starts at `from` ends, as a browser's script
 * data states read it: at its first end tag, except that after "<!--" a
 * "<script" opens a part only "</script" closes, and "-->" ends what "<!--"
 * opened. Returns the index of the end tag, or -1 when it never ends.
 */
function scriptEnd(html: string, from: number): number {
  // In order: plain script text, after "<!--", after "<!--" and then "<script".
  let state: "data" | "escaped" | "doubled" = "data";
  let dashes = 0;
  for (let at = from; at < html.length; at += 1) {
    const character = html[at];
    if (state === "data") {
      if (character !== "<") continue;
      if (endTagAt(html, at, "script")) return at;
      if (html.startsWith("<!--", at)) { state = "escaped"; dashes = 2; at += 3; }
      continue;
    }
    if (character === "-") { dashes += 1; continue; }
    const closesComment = character === ">" && dashes >= 2;
    dashes = 0;
    if (closesComment) { state = "data"; continue; }
    if (character !== "<") continue;
    if (state === "escaped") {
      if (endTagAt(html, at, "script")) return at;
      const { word, end } = lettersAt(html, at + 1);
      const after = html[end];
      if (word === "script" && (isHtmlSpace(after) || after === "/" || after === ">")) { state = "doubled"; at = end; }
      else if (word) at = end - 1;
    } else if (html[at + 1] === "/") {
      const { word, end } = lettersAt(html, at + 2);
      const after = html[end];
      if (word === "script" && (isHtmlSpace(after) || after === "/" || after === ">")) { state = "escaped"; at = end; }
      else at = Math.max(at + 1, end - 1);
    }
  }
  return -1;
}

/** Where a tag whose attributes start at `at` ends, as a browser reads it: just after its ">", or -1 when it never ends. */
function tagEnd(html: string, at: number): number {
  while (at < html.length) {
    if (html[at] === ">") return at + 1;
    if (isHtmlSpace(html[at]) || html[at] === "/") { at += 1; continue; }
    at += 1; // A name may start with "=".
    while (at < html.length && !isHtmlSpace(html[at]) && html[at] !== "/" && html[at] !== ">" && html[at] !== "=") at += 1;
    while (isHtmlSpace(html[at])) at += 1;
    if (html[at] !== "=") continue;
    at += 1;
    while (isHtmlSpace(html[at])) at += 1;
    const quote = html[at];
    if (quote === "\"" || quote === "'") {
      const close = html.indexOf(quote, at + 1);
      if (close === -1) return -1;
      at = close + 1;
    } else {
      while (at < html.length && !isHtmlSpace(html[at]) && html[at] !== ">") at += 1;
    }
  }
  return -1;
}

/**
 * Split markup into text and the tags AXOM knows. Unknown angle brackets are
 * text. A comment is left out up to where a browser ends it. A script, style,
 * embedded page or noscript is read as raw text up to its own end tag, as a
 * browser reads it, so tag-like words inside never open or close anything.
 * Markup that never ends, a comment, raw text or raw text's end tag, hides the
 * rest of the input, as a browser reads it; when more than spaces is hidden,
 * `notes` gets "unclosed-markup".
 */
function tokenize(html: string, notes?: Set<StudyTableNote>): Piece[] {
  const pieces: Piece[] = [];
  const markup = new RegExp(MARKUP);
  let cursor = 0;
  const textTo = (end: number) => { if (end > cursor) pieces.push({ kind: "text", text: html.slice(cursor, end) }); };
  const hideFrom = (from: number) => {
    if (/\S/.test(html.slice(from))) notes?.add("unclosed-markup");
    return pieces;
  };
  for (let match = markup.exec(html); match; match = markup.exec(html)) {
    const at = match.index;
    if (match[0] === "<!--") {
      textTo(at);
      const end = commentEnd(html, at + 4);
      if (end === -1) return hideFrom(at + 4);
      cursor = end;
      markup.lastIndex = end;
      continue;
    }
    const name = match[2].toLowerCase();
    if (!KNOWN.has(name)) continue;
    textTo(at);
    const closing = match[1] === "/";
    const tag: TagToken = { kind: "tag", name, closing, ...(name === "td" || name === "th" ? { attributes: readAttributes(match[3] ?? "") } : {}) };
    pieces.push(tag);
    cursor = at + match[0].length;
    if (closing || !RAW_TEXT.has(name)) continue;
    const end = name === "script" ? scriptEnd(html, cursor) : rawTextEnd(html, cursor, name);
    if (end === -1) return hideFrom(cursor);
    if (/\S/.test(html.slice(cursor, end))) tag.words = true;
    pieces.push({ kind: "tag", name, closing: true });
    const attributes = end + 2 + name.length;
    const after = tagEnd(html, attributes);
    if (after === -1) return hideFrom(attributes);
    cursor = after;
    markup.lastIndex = cursor;
  }
  textTo(html.length);
  return pieces;
}

interface Paragraph { html: string; plain: string; formatted: boolean }

class BlockWriter {
  readonly blocks: QuestionBlock[] = [];
  private paragraph: Paragraph = { html: "", plain: "", formatted: false };
  private readonly formatting = new OpenFormatting();

  text(value: string): void {
    let decoded = decodeEntities(value).replace(/\s+/g, " ");
    // One space between words, also across a tag or after a list marker.
    if (!this.paragraph.plain || this.paragraph.plain.endsWith(" ") || this.paragraph.plain.endsWith("\n")) decoded = decoded.replace(/^ /, "");
    if (!decoded) return;
    this.paragraph.html += escapeRich(decoded);
    this.paragraph.plain += decoded;
  }

  inline(name: string, closing: boolean): void {
    if (closing) {
      this.paragraph.html += this.formatting.closing(name);
      return;
    }
    this.paragraph.html += this.formatting.opening(name);
    this.paragraph.formatted = true;
  }

  lineBreak(): void {
    if (!this.paragraph.plain.trim()) return;
    this.paragraph.html = this.paragraph.html.replace(/ +$/, "") + "<br>";
    this.paragraph.plain = this.paragraph.plain.replace(/ +$/, "") + "\n";
    this.paragraph.formatted = true;
  }

  prefix(value: string): void {
    this.paragraph.html += escapeRich(value);
    this.paragraph.plain += value;
  }

  flush(): void {
    const open = this.formatting.names;
    this.paragraph.html += [...open].reverse().map(tag => `</${tag}>`).join("");
    const plain = this.paragraph.plain.replace(/[ \n]+$/g, "").replace(/^ +/, "");
    if (plain.trim()) {
      // A formatting tag left with nothing inside it carries nothing.
      const html = dropEmptyFormatting(this.paragraph.html.replace(/^(?: |<br>)+/, "").replace(/(?: |<br>)+((?:<\/[a-z]+>)*)$/, "$1"));
      this.blocks.push(this.paragraph.formatted && /<(?:b|strong|i|em|u|sub|sup|br)>/.test(html)
        ? { type: "rich_text", html }
        : { type: "text", text: plain });
    }
    // Formatting does not leak across a block boundary; the next paragraph reopens it.
    this.paragraph = { html: open.map(tag => `<${tag}>`).join(""), plain: "", formatted: open.length > 0 };
  }

  push(block: QuestionBlock): void {
    this.flush();
    this.blocks.push(block);
  }
}

/**
 * Why a table, or other markup, could not be shown exactly as the page shows
 * it. The question is then held, with a reason a person can read
 * (`studyTableNoteMessage`).
 */
export type StudyTableNote = "nested-table" | "overlapping-cells" | "table-too-large" | "unclosed-markup" | "unread-table-tag" | "unshown-markup" | "words-outside-cells";

/** A browser's own ceilings for a span. */
const MAX_COLUMN_SPAN = 1000;
const MAX_ROW_SPAN = 65534;
/** The most places a table is laid out on. Past it, its cells are kept as lines and the question is held. */
const MAX_TABLE_PLACES = 50_000;

/** The characters that can change a span: spaces, a sign and digits. */
const SPAN_CHARACTER = /^[\t\n\f\r +\-0-9]$/;

/**
 * Character references in a span, decoded as a browser decodes them before it
 * reads the number: "&#50;", "&#x32;" and "&#50" are 2, and "&#32;2" is a space,
 * then 2. A reference to any other character stays as written, and reads as no
 * number just as that character would. Of the named references only &Tab;,
 * &NewLine; and &plus; stand for one of those characters.
 */
function decodeSpanReferences(value: string): string {
  return value.replace(/&#[xX]([0-9a-fA-F]+);?|&#([0-9]+);?|&(Tab|NewLine|plus);/g, (match, hex?: string, decimal?: string, name?: string) => {
    if (name) return name === "Tab" ? "\t" : name === "NewLine" ? "\n" : "+";
    const code = hex === undefined ? Number.parseInt(decimal ?? "", 10) : Number.parseInt(hex, 16);
    const character = code > 0 && code < 0x80 ? String.fromCharCode(code) : "";
    return SPAN_CHARACTER.test(character) ? character : match;
  });
}

/**
 * A whole number as a browser reads a span: references decoded, then spaces,
 * then digits; "2.5" and "3px" read 2 and 3. Anything else is none.
 */
function spanNumber(value: string | undefined): number | undefined {
  const match = value === undefined ? null : /^[\t\n\f\r ]*([-+]?)(\d+)/.exec(decodeSpanReferences(value));
  if (!match) return undefined;
  const number = Number(match[2]);
  return match[1] === "-" && number !== 0 ? undefined : number;
}

type Section = "head" | "body" | "foot";
/** `rowSpan` 0 runs to the end of the cell's row group, as on a page. */
interface CellShape { header: boolean; columnSpan: number; rowSpan: number }
/** A cell as read: its words, and the same words as rich text when the page formats them. */
interface CellRead extends CellShape { text: string; html?: string }
/** Rows in one thead, tbody or tfoot, or written straight in the table, share a group: no span runs past it. */
interface RowDraft { cells: CellRead[]; group: number; section: Section }
interface TableDraft {
  rows: RowDraft[];
  section?: Section;
  group: number;
  rowOpen: boolean;
  caption: RichRun;
  captionOpen: boolean;
  cell?: CellShape & { run: RichRun };
  /** Words written between the cells, which a browser moves to just above the table. */
  outside: string;
}

function cellShape(name: string, attributes: ReadonlyMap<string, string> | undefined, section: Section | undefined): CellShape {
  const columns = spanNumber(attributes?.get("colspan"));
  const rows = spanNumber(attributes?.get("rowspan"));
  return {
    header: name === "th" || section === "head",
    columnSpan: Math.min(MAX_COLUMN_SPAN, columns || 1),
    rowSpan: rows === undefined ? 1 : Math.min(MAX_ROW_SPAN, rows),
  };
}

/** A browser shows the first thead at the top and the first tfoot at the bottom, wherever they are written. */
function renderOrder(rows: RowDraft[]): RowDraft[] {
  const head = rows.find(row => row.section === "head")?.group;
  const foot = rows.find(row => row.section === "foot")?.group;
  if (head === undefined && foot === undefined) return rows;
  return [
    ...rows.filter(row => row.group === head),
    ...rows.filter(row => row.group !== head && row.group !== foot),
    ...rows.filter(row => row.group === foot),
  ];
}

interface PlacedCell { row: number; column: number; rowSpan: number; columnSpan: number; text: string; html?: string; header: boolean }

/**
 * Lay the cells out on a grid as a browser does. A cell starts in the first
 * column of its row that no cell from a row above still covers, and the next
 * cell starts after its whole span. Two cells never share a place here: when a
 * span runs into a cell from a row above, as a page can draw them overlapping,
 * the merged cell stops before it and the table is noted.
 */
function placeCells(rows: readonly RowDraft[]): { cells: PlacedCell[]; overlapped: boolean } {
  const groupEnd: number[] = [];
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    groupEnd[index] = index + 1 < rows.length && rows[index + 1].group === rows[index].group ? groupEnd[index + 1] : index;
  }
  const cells: PlacedCell[] = [];
  // Columns a cell from a row above still covers, through row `last`.
  let reaching: Array<{ start: number; end: number; last: number }> = [];
  let overlapped = false;
  rows.forEach((row, rowIndex) => {
    reaching = reaching.filter(entry => entry.last >= rowIndex);
    // The covered columns as sorted runs that neither overlap nor touch, searched by halves.
    const runs: Array<[number, number]> = [];
    for (const { start, end } of [...reaching].sort((a, b) => a.start - b.start)) {
      const tail = runs.at(-1);
      if (tail && start <= tail[1]) tail[1] = Math.max(tail[1], end);
      else runs.push([start, end]);
    }
    const runEndingAfter = (column: number): [number, number] | undefined => {
      let low = 0, high = runs.length;
      while (low < high) {
        const middle = (low + high) >> 1;
        if (runs[middle][1] <= column) low = middle + 1;
        else high = middle;
      }
      return runs[low];
    };
    const started: typeof reaching = [];
    let column = 0;
    for (const cell of row.cells) {
      let run = runEndingAfter(column);
      if (run && run[0] <= column) { column = run[1]; run = runEndingAfter(column); }
      const end = column + cell.columnSpan;
      const stop = run && run[0] < end ? run[0] : end;
      if (stop < end) overlapped = true;
      const last = cell.rowSpan === 0 ? groupEnd[rowIndex] : Math.min(groupEnd[rowIndex], rowIndex + cell.rowSpan - 1);
      cells.push({ row: rowIndex, column, rowSpan: last - rowIndex + 1, columnSpan: stop - column, text: cell.text, html: cell.html, header: cell.header });
      if (last > rowIndex) started.push({ start: column, end, last });
      column = end;
    }
    reaching.push(...started);
  });
  return { cells, overlapped };
}

function finishTable(table: TableDraft, notes?: Set<StudyTableNote>): QuestionBlock[] {
  const caption = table.caption.finish().text;
  const placed = placeCells(renderOrder(table.rows));
  if (placed.overlapped) notes?.add("overlapping-cells");
  // A row with no words is left out, and a span through it is one row shorter.
  const filled: boolean[] = table.rows.map(() => false);
  for (const cell of placed.cells) if (cell.text.trim()) filled[cell.row] = true;
  const keptBefore = [0];
  filled.forEach((kept, index) => { keptBefore[index + 1] = keptBefore[index] + (kept ? 1 : 0); });
  const height = keptBefore[filled.length];
  if (!height) return [];
  const cells = placed.cells.filter(cell => filled[cell.row]).map(cell => ({
    ...cell, row: keptBefore[cell.row], rowSpan: keptBefore[cell.row + cell.rowSpan] - keptBefore[cell.row],
  }));
  // The table ends at the last column a cell starts in: a span past it, as in colspan="100", covers no value.
  const width = cells.reduce((widest, cell) => Math.max(widest, cell.column + 1), 0);

  if (width * height > MAX_TABLE_PLACES) {
    notes?.add("table-too-large");
    const lines: QuestionBlock[] = caption ? [{ type: "text", text: caption }] : [];
    for (let row = 0, at = 0; row < height; row += 1) {
      const words: string[] = [];
      for (; at < cells.length && cells[at].row === row; at += 1) if (cells[at].text) words.push(cells[at].text);
      if (words.length) lines.push({ type: "text", text: words.join(" | ") });
    }
    return lines;
  }

  // A table with any formatted cell keeps every cell as rich text, so a superscript stays raised and 10³ never reads 103.
  const rich = cells.some(cell => cell.html !== undefined);
  const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => ""));
  const firstColumn: Array<PlacedCell | undefined> = [];
  const merges: TableMerge[] = [];
  for (const cell of cells) {
    const columnSpan = Math.min(cell.columnSpan, width - cell.column);
    grid[cell.row][cell.column] = rich ? cell.html ?? escapeRich(cell.text) : cell.text;
    if (cell.column === 0) for (let row = cell.row; row < cell.row + cell.rowSpan; row += 1) firstColumn[row] = cell;
    if (cell.rowSpan > 1 || columnSpan > 1) merges.push({ row: cell.row, column: cell.column, rowSpan: cell.rowSpan, columnSpan });
  }
  // A header row stays a header only when none of its cells runs down into the rows below it.
  const top = cells.filter(cell => cell.row === 0);
  const headed = height > 1 && top.every(cell => cell.header && cell.rowSpan === 1);
  const bodyRows = Array.from({ length: height - (headed ? 1 : 0) }, (_, index) => index + (headed ? 1 : 0));
  const rowHeaders = bodyRows.length > 0
    && bodyRows.every(row => firstColumn[row]?.header === true)
    && cells.every(cell => cell.column === 0 || !cell.header || (headed && cell.row === 0));
  return [{
    type: "table",
    ...(headed ? { headers: grid[0] } : {}),
    rows: headed ? grid.slice(1) : grid,
    ...(caption ? { caption } : {}),
    ...(rowHeaders ? { rowHeaders: true } : {}),
    ...(rich ? { rich: true } : {}),
    ...(merges.length ? { merges } : {}),
  }];
}

/** A table note as the reason a held question gives, naming where the table is. */
export function studyTableNoteMessage(note: StudyTableNote, place: string): string {
  switch (note) {
    case "nested-table":
      return `A table in the ${place} has another table inside one of its cells, which AXOM shows as words in that cell. Compare it with the page.`;
    case "overlapping-cells":
      return `Cells of a table in the ${place} overlap on the study page, so AXOM cannot show that table exactly as the page does. Compare it with the page.`;
    case "table-too-large":
      return `A table in the ${place} spans more rows and columns than AXOM lays out, so its cells are kept as lines of text. Compare it with the page.`;
    case "unclosed-markup":
      return `The ${place} has a comment, script or other markup that never ends, so a browser hides everything after it, and AXOM does too. Check the question against its source.`;
    case "unshown-markup":
      return `The ${place} has a formula, drawing, embedded page, picture, struck-through words or words for a browser without scripts that AXOM does not show as the page does. Compare it with the page.`;
    case "unread-table-tag":
      return `AXOM could not read a table tag in the ${place} the way a browser does, so the table may not look as it does on the page. Compare it with the page.`;
    case "words-outside-cells":
      return `A table in the ${place} has words outside its cells, which a browser shows above the table. AXOM shows them there too. Compare it with the page.`;
  }
}

/**
 * The row and column spans a browser gives a table cell from its start tag, as
 * `cell.rowSpan` and `cell.colSpan` read them, or nothing when the tag is not a
 * cell's, as "<td-x>" is not.
 */
export function studyCellSpans(startTag: string): { rowSpan: number; columnSpan: number } | undefined {
  const cell = tokenize(startTag).find((piece): piece is TagToken => piece.kind === "tag" && !piece.closing && (piece.name === "td" || piece.name === "th"));
  if (!cell) return undefined;
  const { rowSpan, columnSpan } = cellShape(cell.name, cell.attributes, undefined);
  return { rowSpan, columnSpan };
}

/** Tags that end a nested table's cell or row, or its caption or row group. */
const NESTED_BOUNDARY = new Set(["caption", "tbody", "td", "tfoot", "th", "thead", "tr"]);
/** A table tag left in the text is one AXOM could not split as a browser does, as after an unclosed quote. */
const STRAY_TABLE_TAG = /<\/?(?:table|thead|tbody|tfoot|tr|td|th|caption|colgroup|col)(?=[\t\n\f\r />]|$)/i;

/**
 * Read study-page markup into ordered blocks. Text with no markup becomes one
 * text block. The words are never changed, only the markup around them. A
 * table that cannot be shown exactly as the page shows it adds to `notes`.
 */
export function studyHtmlToBlocks(html: unknown, notes?: Set<StudyTableNote>): QuestionBlock[] {
  if (typeof html !== "string" || !html.trim()) return [];
  const writer = new BlockWriter();
  const lists: Array<{ ordered: boolean; count: number }> = [];
  let table: TableDraft | undefined;
  let tableDepth = 0;
  let ignoredDepth = 0;

  const cellText = (value: string) => decodeEntities(value).replace(/\s+/g, " ");
  const closeCell = (draft: TableDraft) => {
    if (draft.cell) {
      const { run, ...shape } = draft.cell;
      draft.rows.at(-1)?.cells.push({ ...shape, ...run.finish() });
    }
    draft.cell = undefined;
  };
  // Where a nested table's cell, row or table ends, its words stay apart in the cell it sits in.
  const keepApart = (draft: TableDraft) => {
    if (draft.cell) draft.cell.run.add(" ");
    else if (draft.captionOpen) draft.caption.add(" ");
    else draft.outside += " ";
  };
  const finish = (draft: TableDraft) => {
    closeCell(draft);
    const outside = draft.outside.replace(/ {2,}/g, " ").trim();
    if (outside) {
      // After a tag AXOM could not read, words it finds outside the cells may sit inside one on the page.
      if (!notes?.has("unread-table-tag")) notes?.add("words-outside-cells");
      writer.push({ type: "text", text: outside });
    }
    for (const block of finishTable(draft, notes)) writer.push(block);
  };
  for (const piece of tokenize(html, notes)) {
    if (piece.kind === "text") {
      if (ignoredDepth) continue;
      const stray = STRAY_TABLE_TAG.test(piece.text);
      if (stray) notes?.add("unread-table-tag");
      if (table) {
        if (table.cell) table.cell.run.add(cellText(piece.text));
        else if (table.captionOpen) table.caption.add(cellText(piece.text));
        else if (!stray) table.outside += cellText(piece.text);
        continue;
      }
      writer.text(piece.text);
      continue;
    }
    const { name, closing } = piece;
    if (IGNORED_CONTENT.has(name)) {
      // Script and style stay out silently. A formula, drawing or embedded page is shown on the page,
      // and so are a noscript's words on a page that reads its markup with scripts off, as the study
      // page AXOM was built for does: leaving one out holds the question. Its markup is never shown as words.
      if (!closing && !ignoredDepth && (SHOWN_ON_PAGE.has(name) || (name === "noscript" && piece.words))) notes?.add("unshown-markup");
      ignoredDepth = Math.max(0, ignoredDepth + (closing ? -1 : 1));
      continue;
    }
    if (ignoredDepth) continue;
    if (!closing && UNSHOWN_INLINE.has(name)) notes?.add("unshown-markup");

    if (name === "table") {
      if (!closing) {
        tableDepth += 1;
        if (tableDepth === 1) {
          writer.flush();
          table = { rows: [], group: 0, rowOpen: false, caption: new RichRun(), captionOpen: false, outside: "" };
        } else if (table) {
          // AXOM draws no table inside a cell, so the question is held to compare with the page.
          notes?.add("nested-table");
          keepApart(table);
        }
      } else if (tableDepth > 0) {
        tableDepth -= 1;
        if (tableDepth === 0 && table) {
          finish(table);
          table = undefined;
        } else if (table) keepApart(table);
      }
      continue;
    }
    if (table) {
      // Formatting stays with the cell or caption it is in, a nested table's too.
      if (KEPT_INLINE.has(name)) {
        const tag = name === "strong" ? "b" : name === "em" ? "i" : name;
        if (table.cell) table.cell.run.inline(tag, closing);
        else if (table.captionOpen) table.caption.inline(tag, closing);
        continue;
      }
      // A nested table's words join the cell they sit in, apart from each other.
      if (tableDepth > 1) {
        if (NESTED_BOUNDARY.has(name) || CELL_BREAK.has(name)) keepApart(table);
        continue;
      }
      if (name === "thead" || name === "tbody" || name === "tfoot") {
        // A row group ends the row and the cell before it.
        closeCell(table);
        table.rowOpen = false;
        table.group += 1;
        table.section = closing ? undefined : name === "thead" ? "head" : name === "tfoot" ? "foot" : "body";
      } else if (name === "caption") table.captionOpen = !closing;
      else if (name === "tr") {
        closeCell(table);
        table.rowOpen = !closing;
        if (!closing) table.rows.push({ cells: [], group: table.group, section: table.section ?? "body" });
      } else if (name === "td" || name === "th") {
        closeCell(table);
        if (!closing) {
          // A cell outside an open row starts a new one, as on a page.
          if (!table.rowOpen) {
            table.rows.push({ cells: [], group: table.group, section: table.section ?? "body" });
            table.rowOpen = true;
          }
          table.cell = { ...cellShape(name, piece.attributes, table.section), run: new RichRun() };
        }
      } else if (CELL_BREAK.has(name)) {
        // A paragraph, list item, rule or line break inside a cell keeps the words on each side apart.
        keepApart(table);
      }
      continue;
    }

    if (KEPT_INLINE.has(name)) { writer.inline(name === "strong" ? "b" : name === "em" ? "i" : name, closing); continue; }
    if (DROPPED_INLINE.has(name)) continue;
    if (name === "br") { writer.lineBreak(); continue; }
    if (name === "hr") { writer.push({ type: "divider" }); continue; }
    if (LIST.has(name)) {
      writer.flush();
      if (!closing) lists.push({ ordered: name === "ol", count: 0 });
      else lists.pop();
      continue;
    }
    if (name === "li") {
      writer.flush();
      if (!closing) {
        const list = lists.at(-1);
        if (list) list.count += 1;
        // Leading spaces do not survive a text block, so depth shows in the marker.
        writer.prefix(list?.ordered ? `${list.count}. ` : lists.length > 1 ? "◦ " : "• ");
      }
      continue;
    }
    if (BLOCK.has(name)) writer.flush();
  }
  if (table) finish(table);
  writer.flush();
  return writer.blocks;
}

/** A table as lines of text. A merged cell's words stand in every place it covers, so each line keeps its own values. */
function tablePlainText(block: TableBlock): string {
  const drawn = [...(block.headers ? [block.headers] : []), ...block.rows].map(row => row.map(cell => block.rich ? richTextAsPlain(cell) : cell));
  for (const merge of block.merges ?? []) {
    const value = drawn[merge.row]?.[merge.column] ?? "";
    for (let row = merge.row; row < Math.min(drawn.length, merge.row + merge.rowSpan); row += 1) {
      for (let column = merge.column; column < Math.min(drawn[row].length, merge.column + merge.columnSpan); column += 1) drawn[row][column] = value;
    }
  }
  return [block.caption, ...drawn.map(row => row.join(" | "))].filter(Boolean).join("\n");
}

/** The same markup as one line of plain text, for labels and choice rationales. */
export function studyHtmlToPlainText(html: unknown, notes?: Set<StudyTableNote>): string {
  if (typeof html !== "string") return "";
  return studyHtmlToBlocks(html, notes).map(block => {
    if (block.type === "text") return block.text;
    if (block.type === "rich_text") return richTextAsPlain(block.html);
    if (block.type === "table") return tablePlainText(block);
    return "";
  }).filter(Boolean).join("\n").trim();
}
