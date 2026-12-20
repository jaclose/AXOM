// Real Chromium judges how AXOM reads a study page's tables, and the words around
// its scripts and styles. Invented markup only.
import { expect, test } from "@playwright/test";
import { studyCellSpans, studyHtmlToBlocks, studyHtmlToPlainText } from "../src/lib/privateLibrary/studyBundleHtml";
import { STUDY_CELL_SPAN_CASES } from "../src/lib/privateLibrary/studyCellSpans.testing";
import { STUDY_AS_WRITTEN_CASES, STUDY_RAW_TEXT_CASES } from "../src/lib/privateLibrary/studyRawText.testing";

test("AXOM shows the words Chromium shows around a script, style, embedded page, noscript or comment, malformed or never ended", async ({ page }) => {
  await page.setContent("<!DOCTYPE html><body></body>");
  // Markup set this way never runs its scripts, as AXOM never does.
  const chromiumShows = (markup: string) => page.evaluate((html) => {
    const host = document.createElement("div");
    host.innerHTML = html;
    document.body.replaceChildren(host);
    return host.innerText.replace(/\s+/g, " ").trim();
  }, markup);
  for (const { html, shown } of STUDY_RAW_TEXT_CASES) {
    expect(await chromiumShows(html), html).toBe(shown);
    expect(studyHtmlToPlainText(html).replace(/\s+/g, " ").trim(), html).toBe(shown);
  }
  // Where AXOM keeps markup as written, Chromium hides words: AXOM's reading is the one that keeps them.
  for (const { html, shown, chromium } of STUDY_AS_WRITTEN_CASES) {
    expect(await chromiumShows(html), html).toBe(chromium);
    expect(studyHtmlToPlainText(html).replace(/\s+/g, " ").trim(), html).toBe(shown);
  }
});

test("AXOM reads each cell's spans as Chromium does, however they are written", async ({ page }) => {
  for (const { tag, spans } of STUDY_CELL_SPAN_CASES) {
    await page.setContent(`<table><tbody><tr>${tag}A</td><td>B</td></tr><tr><td>C</td></tr><tr><td>D</td></tr></tbody></table>`);
    const read = await page.evaluate(() => {
      const cells = [...document.querySelectorAll("td, th")] as HTMLTableCellElement[];
      return { cells: cells.length, rowSpan: cells[0]?.rowSpan, columnSpan: cells[0]?.colSpan };
    });
    if (spans) {
      // The tag made the first of four cells.
      expect(read, tag).toEqual({ cells: 4, ...spans });
      expect(studyCellSpans(tag), tag).toEqual(spans);
    } else {
      // The tag made no cell at all, and AXOM reads none either.
      expect(read.cells, tag).toBe(3);
      expect(studyCellSpans(tag), tag).toBeUndefined();
    }
  }
});

test("AXOM puts every value in the row and column Chromium shows it in", async ({ page }) => {
  const PATIENTS = "<tr><th>Patient</th><th>Test</th><th>Value</th></tr>";
  const tables = [
    // Patient A's span written plainly and as character references: K and 5.8 stay under Test and Value.
    ...["2", "\"&#50;\"", "'&#x32;'", "'&#32;2'", "&#50"].map(span => `<table>${PATIENTS}<tr><td rowspan=${span}>A</td><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>`),
    // A header of two rows over a body, every span written as a reference.
    "<table><thead><tr><th rowspan=\"&#50;\">Patient</th><th colspan='&#x32;'>Serum</th></tr><tr><th>Na</th><th>K</th></tr></thead><tbody><tr><th>A</th><td>130</td><td>5.8</td></tr></tbody></table>",
    // A quote inside an attribute name: the tag ends at the first ">".
    "<table><tr><td title\"x>y\" rowspan=\"2\">a</td><td>b</td></tr><tr><td>c</td></tr></table>",
  ];
  for (const html of tables) {
    await page.setContent(`<style>table{border-collapse:collapse}td,th{padding:0 8px;border:0;font:16px/20px monospace;white-space:nowrap}</style>${html}`);
    // Chromium's grid: rows by where they are drawn, columns by where cells start.
    const drawn = await page.evaluate(() => {
      const rows = [...document.querySelectorAll("tr")].map(row => Math.round(row.getBoundingClientRect().top));
      const cells = ([...document.querySelectorAll("td, th")] as HTMLTableCellElement[]).map(cell => ({
        text: cell.textContent ?? "", top: Math.round((cell.parentElement as HTMLElement).getBoundingClientRect().top),
        left: Math.round(cell.getBoundingClientRect().left), rowSpan: cell.rowSpan, columnSpan: cell.colSpan,
      }));
      const tops = [...new Set(rows)].sort((a, b) => a - b);
      const lefts = [...new Set(cells.map(cell => cell.left))].sort((a, b) => a - b);
      return cells.map(cell => ({ text: cell.text, row: tops.indexOf(cell.top), column: lefts.indexOf(cell.left), rowSpan: cell.rowSpan, columnSpan: cell.columnSpan }));
    });
    const inOrder = <T extends { row: number; column: number }>(cells: T[]) => [...cells].sort((a, b) => a.row - b.row || a.column - b.column);
    const [table] = studyHtmlToBlocks(html);
    if (table?.type !== "table") throw new Error(`no table read from ${html}`);
    const grid = [...(table.headers ? [table.headers] : []), ...table.rows];
    const placed = grid.flatMap((row, rowIndex) => row.flatMap((text, column) => text ? [{ text, row: rowIndex, column }] : []));
    expect(inOrder(placed), html).toEqual(inOrder(drawn.map(({ text, row, column }) => ({ text, row, column }))));
    // Every cell Chromium spans over more than one place is merged in AXOM, at the same place.
    const merged = drawn.filter(cell => cell.rowSpan > 1 || cell.columnSpan > 1)
      .map(({ row, column, rowSpan, columnSpan }) => ({ row, column, rowSpan, columnSpan }));
    expect(inOrder(table.merges ?? []), html).toEqual(inOrder(merged));
  }
});
