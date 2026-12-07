// ===========================================================================
// The small HTML a study page stores in its stems, choices and explanations,
// read into AXOM's ordered question blocks.
//
// Pure text work: no DOM, no network, no script. Only a known tag is a tag;
// "<140 mg/dL" and "TSH < 0.1" stay text. Formatting AXOM keeps (bold,
// italics, sub- and superscript) survives in a rich text block; anything else
// keeps its words and loses its markup. Tables become table blocks and list
// items become numbered or bulleted lines, in the order the page shows them.
// ===========================================================================
import type { QuestionBlock, TableBlock } from "../question-content/blocks";

const KEPT_INLINE = new Set(["b", "strong", "i", "em", "u", "sub", "sup"]);
const DROPPED_INLINE = new Set(["span", "a", "font", "small", "big", "mark", "abbr", "code", "s", "del", "ins", "label", "cite", "q", "time", "img", "kbd", "var", "wbr", "nobr", "center"]);
const BLOCK = new Set(["p", "div", "section", "article", "header", "footer", "blockquote", "pre", "figure", "figcaption", "h1", "h2", "h3", "h4", "h5", "h6", "dl", "dt", "dd"]);
const LIST = new Set(["ul", "ol"]);
const TABLE_PARTS = new Set(["table", "thead", "tbody", "tfoot", "tr", "td", "th", "caption", "colgroup", "col"]);
const IGNORED_CONTENT = new Set(["script", "style", "template", "noscript", "svg", "math", "iframe", "object"]);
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

interface Token { kind: "text"; text: string }
interface TagToken { kind: "tag"; name: string; closing: boolean }
type Piece = Token | TagToken;

/** Split markup into text and the tags AXOM knows. Unknown angle brackets are text. */
function tokenize(html: string): Piece[] {
  const pieces: Piece[] = [];
  const pattern = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/g;
  let cursor = 0;
  for (const match of html.matchAll(pattern)) {
    const at = match.index ?? 0;
    const name = match[2]?.toLowerCase();
    if (match[0].startsWith("<!--")) {
      if (at > cursor) pieces.push({ kind: "text", text: html.slice(cursor, at) });
      cursor = at + match[0].length;
      continue;
    }
    if (!name || !KNOWN.has(name)) continue;
    if (at > cursor) pieces.push({ kind: "text", text: html.slice(cursor, at) });
    pieces.push({ kind: "tag", name, closing: match[1] === "/" });
    cursor = at + match[0].length;
  }
  if (cursor < html.length) pieces.push({ kind: "text", text: html.slice(cursor) });
  return pieces;
}

interface Paragraph { html: string; plain: string; formatted: boolean }

class BlockWriter {
  readonly blocks: QuestionBlock[] = [];
  private paragraph: Paragraph = { html: "", plain: "", formatted: false };
  private open: string[] = [];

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
      const at = this.open.lastIndexOf(name);
      if (at === -1) return;
      // Close what was opened after it, in order, so the markup stays balanced.
      for (const tag of this.open.splice(at).reverse()) this.paragraph.html += `</${tag}>`;
      return;
    }
    this.open.push(name);
    this.paragraph.html += `<${name}>`;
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
    for (const tag of [...this.open].reverse()) this.paragraph.html += `</${tag}>`;
    const plain = this.paragraph.plain.replace(/[ \n]+$/g, "").replace(/^ +/, "");
    if (plain.trim()) {
      let html = this.paragraph.html.replace(/^(?: |<br>)+/, "").replace(/(?: |<br>)+((?:<\/[a-z]+>)*)$/, "$1");
      // A formatting tag left with nothing inside it carries nothing.
      for (let previous = ""; previous !== html;) { previous = html; html = html.replace(/<(b|i|u|sub|sup)><\/\1>/g, ""); }
      this.blocks.push(this.paragraph.formatted && /<(?:b|strong|i|em|u|sub|sup|br)>/.test(html)
        ? { type: "rich_text", html }
        : { type: "text", text: plain });
    }
    this.paragraph = { html: "", plain: "", formatted: false };
    // Formatting does not leak across a block boundary; the next paragraph reopens it.
    const reopened = this.open;
    this.open = [];
    for (const tag of reopened) this.inline(tag, false);
    if (!reopened.length) this.paragraph.formatted = false;
  }

  push(block: QuestionBlock): void {
    this.flush();
    this.blocks.push(block);
  }
}

interface TableDraft { rows: Array<{ cells: string[]; header: boolean[] }>; inHead: boolean; caption: string; cell?: { text: string; header: boolean }; captionOpen: boolean }

function finishTable(table: TableDraft): TableBlock | undefined {
  const rows = table.rows.filter(row => row.cells.some(cell => cell.trim()));
  if (!rows.length) return undefined;
  const width = Math.max(...rows.map(row => row.cells.length));
  const pad = (cells: string[]) => [...cells, ...Array.from({ length: width - cells.length }, () => "")];
  const first = rows[0];
  const headed = first.header.length > 0 && first.header.every(Boolean) && rows.length > 1;
  const body = headed ? rows.slice(1) : rows;
  const rowHeaders = body.length > 0 && body.every(row => row.header[0] === true && row.header.slice(1).every(cell => !cell));
  return {
    type: "table",
    ...(headed ? { headers: pad(first.cells) } : {}),
    rows: body.map(row => pad(row.cells)),
    ...(table.caption.trim() ? { caption: table.caption.trim() } : {}),
    ...(rowHeaders ? { rowHeaders: true } : {}),
  };
}

/**
 * Read study-page markup into ordered blocks. Text with no markup becomes one
 * text block. The words are never changed, only the markup around them.
 */
export function studyHtmlToBlocks(html: unknown): QuestionBlock[] {
  if (typeof html !== "string" || !html.trim()) return [];
  const writer = new BlockWriter();
  const lists: Array<{ ordered: boolean; count: number }> = [];
  let table: TableDraft | undefined;
  let tableDepth = 0;
  let ignoredDepth = 0;

  const cellText = (value: string) => decodeEntities(value).replace(/\s+/g, " ");
  const cleanCell = (value: string) => value.replace(/ {2,}/g, " ").trim();
  for (const piece of tokenize(html)) {
    if (piece.kind === "text") {
      if (ignoredDepth) continue;
      if (table) {
        if (table.cell) table.cell.text += cellText(piece.text);
        else if (table.captionOpen) table.caption += cellText(piece.text);
        continue;
      }
      writer.text(piece.text);
      continue;
    }
    const { name, closing } = piece;
    if (IGNORED_CONTENT.has(name)) {
      ignoredDepth = Math.max(0, ignoredDepth + (closing ? -1 : 1));
      continue;
    }
    if (ignoredDepth) continue;

    if (name === "table") {
      if (!closing) {
        tableDepth += 1;
        if (tableDepth === 1) {
          writer.flush();
          table = { rows: [], inHead: false, caption: "", captionOpen: false };
        }
      } else if (tableDepth > 0) {
        tableDepth -= 1;
        if (tableDepth === 0 && table) {
          if (table.cell) { table.rows.at(-1)?.cells.push(cleanCell(table.cell.text)); table.cell = undefined; }
          const block = finishTable(table);
          if (block) writer.push(block);
          table = undefined;
        }
      }
      continue;
    }
    if (table) {
      // A nested table's words join the cell they sit in.
      if (tableDepth > 1) continue;
      if (name === "thead") table.inHead = !closing;
      else if (name === "caption") table.captionOpen = !closing;
      else if (name === "tr" && !closing) {
        if (table.cell) { table.rows.at(-1)?.cells.push(cleanCell(table.cell.text)); table.cell = undefined; }
        table.rows.push({ cells: [], header: [] });
      } else if ((name === "td" || name === "th") && !closing) {
        if (!table.rows.length) table.rows.push({ cells: [], header: [] });
        if (table.cell) table.rows.at(-1)!.cells.push(cleanCell(table.cell.text));
        const header = name === "th" || table.inHead;
        table.cell = { text: "", header };
        table.rows.at(-1)!.header.push(header);
      } else if ((name === "td" || name === "th") && closing && table.cell) {
        table.rows.at(-1)?.cells.push(cleanCell(table.cell.text));
        table.cell = undefined;
      } else if (name === "br" && table.cell) {
        table.cell.text += " ";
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
  if (table) {
    if (table.cell) table.rows.at(-1)?.cells.push(cleanCell(table.cell.text));
    const block = finishTable(table);
    if (block) writer.push(block);
  }
  writer.flush();
  return writer.blocks;
}

/** The same markup as one line of plain text, for labels and choice rationales. */
export function studyHtmlToPlainText(html: unknown): string {
  if (typeof html !== "string") return "";
  return studyHtmlToBlocks(html).map(block => {
    if (block.type === "text") return block.text;
    if (block.type === "rich_text") return decodeEntities(block.html.replace(/<br>/g, "\n").replace(/<\/?[a-z]+>/g, ""));
    if (block.type === "table") return [block.caption, ...(block.headers ? [block.headers.join(" | ")] : []), ...block.rows.map(row => row.join(" | "))].filter(Boolean).join("\n");
    return "";
  }).filter(Boolean).join("\n").trim();
}
