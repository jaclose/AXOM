// ===========================================================================
// The small HTML a study page stores in its stems, choices and explanations,
// read into AXOM's ordered question blocks.
//
// Pure text work: no DOM, no network, no script. Only a known tag is a tag;
// "<140 mg/dL" and "TSH < 0.1" stay text. Formatting AXOM keeps (bold,
// italics, sub- and superscript) survives in a rich text block; anything else
// keeps its words and loses its markup. Tables become table blocks and list
// items become numbered or bulleted lines, in the order the page shows them.
// A table is laid out the way a browser lays it out: a cell that spans rows or
// columns stays one merged cell, and every value keeps its row and column.
// ===========================================================================
import type { QuestionBlock, TableBlock, TableMerge } from "../question-content/blocks";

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
/** Only a table cell keeps its attributes: its spans are the only ones AXOM reads. */
interface TagToken { kind: "tag"; name: string; closing: boolean; attributes?: string }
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
    pieces.push({ kind: "tag", name, closing: match[1] === "/", ...(name === "td" || name === "th" ? { attributes: match[3] ?? "" } : {}) });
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

/**
 * Why a table could not be shown exactly as the page shows it. The question is
 * then held, with a reason a person can read (`studyTableNoteMessage`).
 */
export type StudyTableNote = "overlapping-cells" | "table-too-large";

/** A browser's own ceilings for a span. */
const MAX_COLUMN_SPAN = 1000;
const MAX_ROW_SPAN = 65534;
/** The most places a table is laid out on. Past it, its cells are kept as lines and the question is held. */
const MAX_TABLE_PLACES = 50_000;

/** The value of one attribute as a browser reads it: the name in any letter case, the first one written wins. */
function attributeValue(attributes: string | undefined, wanted: string): string | undefined {
  for (const match of (attributes ?? "").matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g)) {
    if (match[1].toLowerCase() === wanted) return match[2] ?? match[3] ?? match[4] ?? "";
  }
  return undefined;
}

/** A whole number as a browser reads a span: spaces, then digits; "2.5" and "3px" read 2 and 3. Anything else is none. */
function spanNumber(value: string | undefined): number | undefined {
  const match = value === undefined ? null : /^[\t\n\f\r ]*([-+]?)(\d+)/.exec(value);
  if (!match) return undefined;
  const number = Number(match[2]);
  return match[1] === "-" && number !== 0 ? undefined : number;
}

type Section = "head" | "body" | "foot";
/** `rowSpan` 0 runs to the end of the cell's row group, as on a page. */
interface CellDraft { text: string; header: boolean; columnSpan: number; rowSpan: number }
/** Rows in one thead, tbody or tfoot, or written straight in the table, share a group: no span runs past it. */
interface RowDraft { cells: CellDraft[]; group: number; section: Section }
interface TableDraft {
  rows: RowDraft[];
  section?: Section;
  group: number;
  rowOpen: boolean;
  caption: string;
  captionOpen: boolean;
  cell?: CellDraft;
}

function cellDraft(name: string, attributes: string | undefined, section: Section | undefined): CellDraft {
  const columns = spanNumber(attributeValue(attributes, "colspan"));
  const rows = spanNumber(attributeValue(attributes, "rowspan"));
  return {
    text: "",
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

interface PlacedCell { row: number; column: number; rowSpan: number; columnSpan: number; text: string; header: boolean }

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
      cells.push({ row: rowIndex, column, rowSpan: last - rowIndex + 1, columnSpan: stop - column, text: cell.text, header: cell.header });
      if (last > rowIndex) started.push({ start: column, end, last });
      column = end;
    }
    reaching.push(...started);
  });
  return { cells, overlapped };
}

function finishTable(table: TableDraft, notes?: Set<StudyTableNote>): QuestionBlock[] {
  const caption = table.caption.trim();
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

  const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => ""));
  const firstColumn: Array<PlacedCell | undefined> = [];
  const merges: TableMerge[] = [];
  for (const cell of cells) {
    const columnSpan = Math.min(cell.columnSpan, width - cell.column);
    grid[cell.row][cell.column] = cell.text;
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
    ...(merges.length ? { merges } : {}),
  }];
}

/** A table note as the reason a held question gives, naming where the table is. */
export function studyTableNoteMessage(note: StudyTableNote, place: string): string {
  return note === "overlapping-cells"
    ? `Cells of a table in the ${place} overlap on the study page, so AXOM cannot show that table exactly as the page does. Compare it with the page.`
    : `A table in the ${place} spans more rows and columns than AXOM lays out, so its cells are kept as lines of text. Compare it with the page.`;
}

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
  const cleanCell = (value: string) => value.replace(/ {2,}/g, " ").trim();
  const closeCell = (draft: TableDraft) => {
    if (draft.cell) draft.rows.at(-1)?.cells.push({ ...draft.cell, text: cleanCell(draft.cell.text) });
    draft.cell = undefined;
  };
  const finish = (draft: TableDraft) => {
    closeCell(draft);
    for (const block of finishTable(draft, notes)) writer.push(block);
  };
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
          table = { rows: [], group: 0, rowOpen: false, caption: "", captionOpen: false };
        }
      } else if (tableDepth > 0) {
        tableDepth -= 1;
        if (tableDepth === 0 && table) {
          finish(table);
          table = undefined;
        }
      }
      continue;
    }
    if (table) {
      // A nested table's words join the cell they sit in.
      if (tableDepth > 1) continue;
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
          table.cell = cellDraft(name, piece.attributes, table.section);
        }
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
  if (table) finish(table);
  writer.flush();
  return writer.blocks;
}

/** A table as lines of text. A merged cell's words stand in every place it covers, so each line keeps its own values. */
function tablePlainText(block: TableBlock): string {
  const drawn = [...(block.headers ? [block.headers] : []), ...block.rows].map(row => [...row]);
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
    if (block.type === "rich_text") return decodeEntities(block.html.replace(/<br>/g, "\n").replace(/<\/?[a-z]+>/g, ""));
    if (block.type === "table") return tablePlainText(block);
    return "";
  }).filter(Boolean).join("\n").trim();
}
