// @vitest-environment node
// Invented markup only. No study page content is used here.
import { describe, expect, it } from "vitest";
import { decodeEntities, studyCellSpans, studyHtmlToBlocks, studyHtmlToPlainText, studyTableNoteMessage, type StudyTableNote } from "./studyBundleHtml";
import { inspectRichText, type TableBlock } from "../question-content/blocks";
import { STUDY_CELL_SPAN_CASES } from "./studyCellSpans.testing";
import { STUDY_AS_WRITTEN_CASES, STUDY_RAW_TEXT_CASES } from "./studyRawText.testing";

describe("study page markup", () => {
  it("keeps plain words as one text block, including comparisons that look like tags", () => {
    expect(studyHtmlToBlocks("Glucose <140 mg/dL and TSH < 0.1 on day 3")).toEqual([
      { type: "text", text: "Glucose <140 mg/dL and TSH < 0.1 on day 3" },
    ]);
    expect(studyHtmlToBlocks("")).toEqual([]);
    expect(studyHtmlToBlocks(undefined)).toEqual([]);
    expect(studyHtmlToBlocks(42)).toEqual([]);
  });

  it("keeps AXOM's formatting tags and escapes the words inside them", () => {
    expect(studyHtmlToBlocks("<strong>Na</strong><sup>+</sup> falls below <em>120</em> &amp; K<sub>2</sub> &lt; 3")).toEqual([
      { type: "rich_text", html: "<b>Na</b><sup>+</sup> falls below <i>120</i> &amp; K<sub>2</sub> &lt; 3" },
    ]);
  });

  it("drops markup AXOM does not run and never keeps a script's text", () => {
    expect(studyHtmlToBlocks('<span class="x" onclick="alert(1)">Invented <a href="https://example.com">stem</a></span><script>alert("no")</script><style>p{}</style>')).toEqual([
      { type: "text", text: "Invented stem" },
    ]);
  });

  it("reads a script, style, embedded page, noscript or comment as Chromium does, malformed or never ended, and holds what it hides", () => {
    for (const { html, shown, held } of STUDY_RAW_TEXT_CASES) {
      const notes = new Set<StudyTableNote>();
      expect(studyHtmlToPlainText(html, notes).replace(/\s+/g, " ").trim(), html).toBe(shown);
      expect([...notes].sort(), html).toEqual([...(held ?? [])].sort());
    }
    expect(studyTableNoteMessage("unclosed-markup", "choice B")).toBe(
      "The choice B has a comment, script or other markup that never ends, so a browser hides everything after it, and AXOM does too. Check the question against its source.",
    );
    // In a cell, the words on both sides of a style or comment stay in that cell, and the next cell keeps its place.
    for (const part of ["<style>/* <style> */</style>", "<!-- x -->", "<!-->"]) {
      const notes = new Set<StudyTableNote>();
      expect(studyHtmlToBlocks(`<table><tr><td>120${part}/80</td><td>mmHg</td></tr></table>`, notes), part).toEqual([
        { type: "table", rows: [["120/80", "mmHg"]] },
      ]);
      expect(notes.size, part).toBe(0);
    }
    // A comment that never ends in a cell hides the rest of the table, as a browser does, and holds it.
    const notes = new Set<StudyTableNote>();
    expect(studyHtmlToBlocks("<table><tr><td>120<!-- x /80</td><td>mmHg</td></tr></table>", notes)).toEqual([
      { type: "table", rows: [["120"]] },
    ]);
    expect([...notes]).toEqual(["unclosed-markup"]);
  });

  it("keeps as written a \"<\" that starts no comment and no tag it knows that ends, where Chromium would hide words", () => {
    for (const { html, shown } of STUDY_AS_WRITTEN_CASES) {
      const notes = new Set<StudyTableNote>();
      expect(studyHtmlToPlainText(html, notes).replace(/\s+/g, " ").trim(), html).toBe(shown);
      expect(notes.size, html).toBe(0);
    }
  });

  it("splits paragraphs and keeps line breaks inside one", () => {
    expect(studyHtmlToBlocks("<p>First invented line<br>second line</p><div>Next paragraph</div><hr><p> </p>")).toEqual([
      { type: "rich_text", html: "First invented line<br>second line" },
      { type: "text", text: "Next paragraph" },
      { type: "divider" },
    ]);
  });

  it("numbers ordered lists, bullets the rest and indents a nested list", () => {
    expect(studyHtmlToBlocks("<ol><li> Alpha</li><li>Beta<ul><li>Inner</li></ul></li></ol>")).toEqual([
      { type: "text", text: "1. Alpha" },
      { type: "text", text: "2. Beta" },
      { type: "text", text: "◦ Inner" },
    ]);
  });

  it("reads a lab table with headers, row headers and a caption, in place", () => {
    const blocks = studyHtmlToBlocks(
      "<p>Before the table</p><table><caption>Invented labs</caption><tr><th>Test</th><th>Value</th></tr>"
      + "<tr><th>Sodium</th><td>131 mEq/L</td></tr><tr><th>Potassium</th><td>5.9 <br>mEq/L</td></tr></table><p>After the table</p>",
    );
    expect(blocks).toEqual([
      { type: "text", text: "Before the table" },
      { type: "table", headers: ["Test", "Value"], rows: [["Sodium", "131 mEq/L"], ["Potassium", "5.9 mEq/L"]], caption: "Invented labs", rowHeaders: true },
      { type: "text", text: "After the table" },
    ]);
  });

  it("pads ragged rows and keeps a headerless table as rows", () => {
    expect(studyHtmlToBlocks("<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>")).toEqual([
      { type: "table", rows: [["a", "b"], ["c", ""]] },
    ]);
  });

  it("does not leave an empty formatting tag behind", () => {
    expect(studyHtmlToBlocks("<p><b>Bold heading</b></p><p><b></b>Plain words</p>")).toEqual([
      { type: "rich_text", html: "<b>Bold heading</b>" },
      { type: "text", text: "Plain words" },
    ]);
  });

  it("decodes character references and keeps an unknown name as written", () => {
    expect(decodeEntities("&alpha;&#8805;&#x2192;&micro;&notaname;&#xD800;")).toBe("α≥→µ&notaname;&#xD800;");
  });

  it("reads markup as one plain line for labels and rationales", () => {
    expect(studyHtmlToPlainText("<p>Na<sup>+</sup> &amp; K<sup>+</sup></p><table><tr><td>x</td><td>y</td></tr></table>")).toBe("Na⁺ & K⁺\nx | y");
    expect(studyHtmlToPlainText(null)).toBe("");
  });
});

// Merged cells, as a browser lays them out: a value stays in the row and
// column the page shows it in, and a merged cell is kept as one cell.
describe("study page tables with merged cells", () => {
  const PATIENTS = "<tr><th>Patient</th><th>Test</th><th>Value</th></tr>";

  it("keeps a row under the cell that spans it", () => {
    const notes = new Set<StudyTableNote>();
    const html = `<table>${PATIENTS}<tr><td rowspan="2">A</td><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>`;
    expect(studyHtmlToBlocks(html, notes)).toEqual([{
      type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["", "K", "5.8"]],
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
    expect(notes.size).toBe(0);
    // Each line names its own patient, also once the lines are joined into one.
    expect(studyHtmlToPlainText(html)).toBe("Patient | Test | Value\nA | Na | 130\nA | K | 5.8");
  });

  it("reads span attributes in any letter case, quoted, single quoted or bare", () => {
    const expected = [{
      type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["", "K", "5.8"]],
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    }];
    for (const attribute of ["ROWSPAN='2'", "RowSpan=2", "rowspan = \"2\"", "class=\"x\" rowspan=\" 2 \"", "title='rowspan=5' rowspan=2"]) {
      expect(studyHtmlToBlocks(`<table>${PATIENTS}<tr><td ${attribute}>A</td><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>`), attribute).toEqual(expected);
    }
    // A span written in another attribute's value or name is not a span.
    expect(studyHtmlToBlocks("<table><tr><td data-rowspan=\"2\">A</td><td title=\"rowspan=2\">B</td></tr><tr><td>C</td><td>D</td></tr></table>")).toEqual([
      { type: "table", rows: [["A", "B"], ["C", "D"]] },
    ]);
  });

  it("keeps a header that spans columns over the columns it names", () => {
    expect(studyHtmlToBlocks("<table><tr><th>Patient</th><th colspan=\"2\">Sodium</th></tr><tr><td>A</td><td>130</td><td>mEq/L</td></tr></table>")).toEqual([{
      type: "table", headers: ["Patient", "Sodium", ""], rows: [["A", "130", "mEq/L"]],
      merges: [{ row: 0, column: 1, rowSpan: 1, columnSpan: 2 }],
    }]);
  });

  it("keeps the values after a data cell that spans columns in their own columns", () => {
    const html = "<table><tr><th>Test</th><th>Day 1</th><th>Day 2</th><th>Unit</th></tr>"
      + "<tr><td>Na</td><td colspan=\"2\">130</td><td>mEq/L</td></tr><tr><td>K</td><td>5.8</td><td>6.1</td><td>mEq/L</td></tr></table>";
    expect(studyHtmlToBlocks(html)).toEqual([{
      type: "table", headers: ["Test", "Day 1", "Day 2", "Unit"], rows: [["Na", "130", "", "mEq/L"], ["K", "5.8", "6.1", "mEq/L"]],
      merges: [{ row: 1, column: 1, rowSpan: 1, columnSpan: 2 }],
    }]);
    expect(studyHtmlToPlainText(html)).toBe("Test | Day 1 | Day 2 | Unit\nNa | 130 | 130 | mEq/L\nK | 5.8 | 6.1 | mEq/L");
  });

  it("places a cell that spans rows and columns, and the cells around it", () => {
    const html = "<table><tr><td rowspan=\"2\" colspan=\"2\">Shared</td><td>x</td></tr><tr><td>y</td></tr><tr><td>p</td><td>q</td><td>r</td></tr></table>";
    expect(studyHtmlToBlocks(html)).toEqual([{
      type: "table", rows: [["Shared", "", "x"], ["", "", "y"], ["p", "q", "r"]],
      merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 2 }],
    }]);
    expect(studyHtmlToPlainText(html)).toBe("Shared | Shared | x\nShared | Shared | y\np | q | r");
  });

  it("keeps a header of two rows as drawn rows, so no merged header runs into the body", () => {
    const html = "<table><thead><tr><th rowspan=\"2\">Patient</th><th colspan=\"2\">Serum</th></tr><tr><th>Na</th><th>K</th></tr></thead>"
      + "<tbody><tr><th>A</th><td>130</td><td>5.8</td></tr><tr><th>B</th><td>141</td><td>4.0</td></tr></tbody></table>";
    expect(studyHtmlToBlocks(html)).toEqual([{
      type: "table",
      rows: [["Patient", "Serum", ""], ["", "Na", "K"], ["A", "130", "5.8"], ["B", "141", "4.0"]],
      merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }, { row: 0, column: 1, rowSpan: 1, columnSpan: 2 }],
    }]);
    // A header of one row over two-row groups keeps its header and its row headers.
    expect(studyHtmlToBlocks("<table><tr><th>Group</th><th>Test</th><th>Value</th></tr><tr><th rowspan=\"2\">Serum</th><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>")).toEqual([{
      type: "table", headers: ["Group", "Test", "Value"], rows: [["Serum", "Na", "130"], ["", "K", "5.8"]], rowHeaders: true,
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
  });

  it("reads a span the page cannot mean the way a browser does", () => {
    // Zero, negative or unreadable column spans are one column; "2.5" and "3px" read their leading number.
    for (const value of ["0", "-2", "abc", "", "1"]) {
      expect(studyHtmlToBlocks(`<table><tr><td colspan="${value}">a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>`), value).toEqual([
        { type: "table", rows: [["a", "b"], ["c", "d"]] },
      ]);
    }
    expect(studyHtmlToBlocks("<table><tr><td colspan=\"2.5\">a</td><td rowspan=\"2px\">b</td></tr><tr><td>c</td><td>d</td></tr></table>")).toEqual([{
      type: "table", rows: [["a", "", "b"], ["c", "d", ""]],
      merges: [{ row: 0, column: 0, rowSpan: 1, columnSpan: 2 }, { row: 0, column: 2, rowSpan: 2, columnSpan: 1 }],
    }]);
    // A negative or unreadable row span is one row.
    expect(studyHtmlToBlocks("<table><tr><td rowspan=\"-1\">a</td><td rowspan=\"x\">b</td></tr><tr><td>c</td><td>d</td></tr></table>")).toEqual([
      { type: "table", rows: [["a", "b"], ["c", "d"]] },
    ]);
  });

  it("bounds a span that runs past the table to the rows and columns the table has", () => {
    const notes = new Set<StudyTableNote>();
    // A full-width note written as colspan="100", and a row span past the last row.
    expect(studyHtmlToBlocks("<table><tr><td colspan=\"100\">Invented note</td></tr><tr><td rowspan=\"99999\">a</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr></table>", notes)).toEqual([{
      type: "table", rows: [["Invented note", "", ""], ["a", "b", "c"], ["", "d", "e"]],
      merges: [{ row: 0, column: 0, rowSpan: 1, columnSpan: 3 }, { row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
    expect(notes.size).toBe(0);
    // rowspan="0" runs to the end of its row group, and no span runs into the next group.
    expect(studyHtmlToBlocks("<table><tbody><tr><td rowspan=\"0\">a</td><td>b</td></tr><tr><td rowspan=\"3\">c</td></tr></tbody><tbody><tr><td>d</td><td>e</td></tr></tbody></table>")).toEqual([{
      type: "table", rows: [["a", "b"], ["", "c"], ["d", "e"]],
      merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
  });

  it("holds a table whose cells overlap, and keeps every value in the column a browser puts it in", () => {
    const notes = new Set<StudyTableNote>();
    // Row 2's column span runs into the cell row 1 spans down: a browser draws them on top of each other
    // and puts "e" after the whole span, in a fourth column.
    expect(studyHtmlToBlocks("<table><tr><td>a</td><td rowspan=\"2\">b</td><td>c</td></tr><tr><td colspan=\"3\">d</td><td>e</td></tr></table>", notes)).toEqual([{
      type: "table", rows: [["a", "b", "c", ""], ["d", "", "", "e"]],
      merges: [{ row: 0, column: 1, rowSpan: 2, columnSpan: 1 }],
    }]);
    expect([...notes]).toEqual(["overlapping-cells"]);
  });

  it("keeps the cells of a table too large to lay out as lines, and holds it", () => {
    const notes = new Set<StudyTableNote>();
    const row = Array.from({ length: 60 }, (_, index) => `<td colspan="1000">v${index}</td>`).join("");
    const blocks = studyHtmlToBlocks(`<p>Before</p><table><caption>Invented wide table</caption><tr>${row}</tr><tr><td>last</td></tr></table>`, notes);
    expect(blocks[0]).toEqual({ type: "text", text: "Before" });
    expect(blocks[1]).toEqual({ type: "text", text: "Invented wide table" });
    expect(blocks[2]).toEqual({ type: "text", text: Array.from({ length: 60 }, (_, index) => `v${index}`).join(" | ") });
    expect(blocks[3]).toEqual({ type: "text", text: "last" });
    expect(blocks).toHaveLength(4);
    expect([...notes]).toEqual(["table-too-large"]);
  });

  it("puts a footer written before the body at the bottom, where a browser shows it", () => {
    expect(studyHtmlToBlocks("<table><thead><tr><th>Test</th><th>Value</th></tr></thead><tfoot><tr><td>Total</td><td>2</td></tr></tfoot>"
      + "<tbody><tr><td>Na</td><td>1</td></tr><tr><td>K</td><td>1</td></tr></tbody></table>")).toEqual([
      { type: "table", headers: ["Test", "Value"], rows: [["Na", "1"], ["K", "1"], ["Total", "2"]] },
    ]);
  });

  it("starts a new row for a cell after a closed row, as a browser does", () => {
    expect(studyHtmlToBlocks("<table><tr><td>a</td><td>b</td></tr><td>c</td><td>d</td></table>")).toEqual([
      { type: "table", rows: [["a", "b"], ["c", "d"]] },
    ]);
  });

  it("keeps ordinary tables as they were: rectangular, ragged, span of one and a line break in a cell", () => {
    expect(studyHtmlToBlocks("<table><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>")).toEqual([{ type: "table", rows: [["a", "b"], ["c", "d"]] }]);
    expect(studyHtmlToBlocks("<table><tr><td>a</td><td>b</td><td>c</td></tr><tr><td>d</td></tr></table>")).toEqual([{ type: "table", rows: [["a", "b", "c"], ["d", "", ""]] }]);
    expect(studyHtmlToBlocks("<table><tr><td colspan=\"1\" rowspan=\"1\">a</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>")).toEqual([{ type: "table", rows: [["a", "b"], ["c", "d"]] }]);
    expect(studyHtmlToBlocks("<table><tr><td>5.9<br>mEq/L</td><td>b</td></tr><tr><td>c</td><td>d</td></tr></table>")).toEqual([{ type: "table", rows: [["5.9 mEq/L", "b"], ["c", "d"]] }]);
    // An empty row is left out, and a span through it is one row shorter.
    expect(studyHtmlToBlocks("<table><tr><td rowspan=\"3\">a</td><td>b</td></tr><tr><td></td></tr><tr><td>c</td></tr></table>")).toEqual([{
      type: "table", rows: [["a", "b"], ["", "c"]], merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
  });
});

describe("study page spans written as character references, and table markup a browser reads differently", () => {
  const PATIENTS = "<tr><th>Patient</th><th>Test</th><th>Value</th></tr>";
  const patients = (span: string) => `<table>${PATIENTS}<tr><td rowspan=${span}>A</td><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>`;

  it("reads each cell's spans as Chromium does", () => {
    for (const { tag, spans } of STUDY_CELL_SPAN_CASES) expect(studyCellSpans(tag), tag).toEqual(spans);
  });

  it("keeps the row under patient A when the span is written as a character reference", () => {
    const expected = [{
      type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["", "K", "5.8"]],
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    }];
    for (const span of ["2", "\"&#50;\"", "'&#x32;'", "'&#32;2'", "\"&#50\"", "&#50;", "\"&Tab;2\""]) {
      const notes = new Set<StudyTableNote>();
      expect(studyHtmlToBlocks(patients(span), notes), span).toEqual(expected);
      expect(notes.size, span).toBe(0);
      expect(studyHtmlToPlainText(patients(span)), span).toBe("Patient | Test | Value\nA | Na | 130\nA | K | 5.8");
    }
    // A reference to a character no number starts with leaves one row, as in a browser.
    expect(studyHtmlToBlocks(patients("\"&nbsp;2\""))).toEqual([
      { type: "table", headers: ["Patient", "Test", "Value"], rows: [["A", "Na", "130"], ["K", "5.8", ""]] },
    ]);
  });

  it("reads references in header and body spans, and still holds cells that overlap", () => {
    expect(studyHtmlToBlocks("<table><thead><tr><th rowspan=\"&#50;\">Patient</th><th colspan='&#x32;'>Serum</th></tr><tr><th>Na</th><th>K</th></tr></thead>"
      + "<tbody><tr><th>A</th><td>130</td><td>5.8</td></tr></tbody></table>")).toEqual([{
      type: "table", rows: [["Patient", "Serum", ""], ["", "Na", "K"], ["A", "130", "5.8"]],
      merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }, { row: 0, column: 1, rowSpan: 1, columnSpan: 2 }],
    }]);
    expect(studyHtmlToBlocks("<table><tr><th>Group</th><th>Test</th><th>Value</th></tr><tr><th rowspan=\"&#x32;\">Serum</th><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>")).toEqual([{
      type: "table", headers: ["Group", "Test", "Value"], rows: [["Serum", "Na", "130"], ["", "K", "5.8"]], rowHeaders: true,
      merges: [{ row: 1, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
    const notes = new Set<StudyTableNote>();
    expect(studyHtmlToBlocks("<table><tr><td>a</td><td rowspan=\"&#50;\">b</td><td>c</td></tr><tr><td colspan='&#x33;'>d</td><td>e</td></tr></table>", notes)).toEqual([{
      type: "table", rows: [["a", "b", "c", ""], ["d", "", "", "e"]],
      merges: [{ row: 0, column: 1, rowSpan: 2, columnSpan: 1 }],
    }]);
    expect([...notes]).toEqual(["overlapping-cells"]);
  });

  it("splits a cell tag where a browser does: a quote opens a value only right after \"=\"", () => {
    const notes = new Set<StudyTableNote>();
    // The tag ends at the first ">", so the span is words in the cell, as Chromium shows them.
    expect(studyHtmlToBlocks("<table><tr><td title\"x>y\" rowspan=\"2\">a</td><td>b</td></tr><tr><td>c</td></tr></table>", notes)).toEqual([
      { type: "table", rows: [["y\" rowspan=\"2\">a", "b"], ["c", ""]] },
    ]);
    // A ">" inside a quoted value is part of the value.
    expect(studyHtmlToBlocks("<table><tr><td class=\"a\" title='b>c' rowspan=\"2\">a</td><td>b</td></tr><tr><td>c</td></tr></table>", notes)).toEqual([{
      type: "table", rows: [["a", "b"], ["", "c"]], merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
    expect(notes.size).toBe(0);
  });

  it("holds a table with a tag AXOM cannot split as a browser does: an unclosed quote, or a \"<\" inside the tag", () => {
    for (const html of [
      "<table><tr><td class=\"a>a</td><td>b</td></tr></table>",
      "<table><tr><td title=a<b rowspan=2>a</td><td>b</td></tr></table>",
      "<table><tr><td<b>a</td></tr></table>",
    ]) {
      const notes = new Set<StudyTableNote>();
      studyHtmlToBlocks(html, notes);
      expect([...notes], html).toEqual(["unread-table-tag"]);
    }
    expect(studyTableNoteMessage("unread-table-tag", "stem")).toBe(
      "AXOM could not read a table tag in the stem the way a browser does, so the table may not look as it does on the page. Compare it with the page.",
    );
  });

  it("keeps words written outside a table's cells above the table, where a browser shows them, and holds it", () => {
    const notes = new Set<StudyTableNote>();
    expect(studyHtmlToBlocks("<p>Before</p><table>\n  <tr>Invented <b>note</b><td>a</td>\n  </tr>\n</table>", notes)).toEqual([
      { type: "text", text: "Before" },
      { type: "text", text: "Invented note" },
      { type: "table", rows: [["a"]] },
    ]);
    expect([...notes]).toEqual(["words-outside-cells"]);
    // So is another element written where a cell would be: a browser moves it, and its words, out of the table.
    const moved = new Set<StudyTableNote>();
    expect(studyHtmlToBlocks("<table><tr><td-x>a</td><td>b</td></tr></table>", moved)).toEqual([
      { type: "text", text: "<td-x>a" },
      { type: "table", rows: [["b"]] },
    ]);
    expect([...moved]).toEqual(["words-outside-cells"]);
    expect(studyTableNoteMessage("words-outside-cells", "explanation")).toBe(
      "A table in the explanation has words outside its cells, which a browser shows above the table. AXOM shows them there too. Compare it with the page.",
    );
    // Spaces and line breaks between a table's tags are not words.
    const clean = new Set<StudyTableNote>();
    studyHtmlToBlocks("<table>\n  <tr>\n    <td>a</td>\n  </tr>\n</table>", clean);
    expect(clean.size).toBe(0);
  });
});

// Maintenance STUDY-TABLE-EXPONENT-FIDELITY: sub- and superscripts keep their meaning. A table keeps them as
// formatting; one line of text writes them as raised or lowered characters, or marks them where none exists.
// Words written plainly, as a literal 103, stay exactly as written.
describe("study page sub- and superscripts, in tables and in one line of text", () => {
  const cell = (inner: string) => `<table><tr><td>${inner}</td></tr></table>`;

  it("keeps a power of ten, a negative power, a charge and a chemical formula in a table cell as formatting", () => {
    for (const [inner, html, plain] of [
      ["10<sup>3</sup>/µL", "10<sup>3</sup>/µL", "10³/µL"],
      ["10<sup>−3</sup> mol/L", "10<sup>−3</sup> mol/L", "10⁻³ mol/L"],
      ["10<sup>-3</sup> mol/L", "10<sup>-3</sup> mol/L", "10⁻³ mol/L"],
      ["H<sub>2</sub>O", "H<sub>2</sub>O", "H₂O"],
      ["HCO<sub>3</sub><sup>-</sup>", "HCO<sub>3</sub><sup>-</sup>", "HCO₃⁻"],
      ["<strong>Ca<sup>2+</sup></strong>", "<b>Ca<sup>2+</sup></b>", "Ca²⁺"],
    ]) {
      const notes = new Set<StudyTableNote>();
      expect(studyHtmlToBlocks(cell(inner), notes), inner).toEqual([{ type: "table", rows: [[html]], rich: true }]);
      expect(studyHtmlToPlainText(cell(inner)), inner).toBe(plain);
      expect(notes.size, inner).toBe(0);
    }
  });

  it("keeps formatting in a merged cell and in headers, and its notation on every line the cell covers", () => {
    const merged = "<table><tr><td rowspan=2>10<sup>3</sup></td><td>A</td></tr><tr><td>B</td></tr></table>";
    expect(studyHtmlToBlocks(merged)).toEqual([{
      type: "table", rows: [["10<sup>3</sup>", "A"], ["", "B"]], rich: true, merges: [{ row: 0, column: 0, rowSpan: 2, columnSpan: 1 }],
    }]);
    expect(studyHtmlToPlainText(merged)).toBe("10³ | A\n10³ | B");
    const headed = "<table><tr><th>Test</th><th>Count (×10<sup>9</sup>/L)</th></tr><tr><td>WBC</td><td>7.2</td></tr></table>";
    expect(studyHtmlToBlocks(headed)).toEqual([{ type: "table", headers: ["Test", "Count (×10<sup>9</sup>/L)"], rows: [["WBC", "7.2"]], rich: true }]);
    expect(studyHtmlToPlainText(headed)).toBe("Test | Count (×10⁹/L)\nWBC | 7.2");
  });

  it("escapes the words around formatting, so a formatted table runs no markup and keeps every character", () => {
    const html = "<table><tr><td>TSH &lt; 0.1 &amp; T<sub>4</sub></td><td>a <i>b</i> &gt; c</td><td>plain & 103</td></tr></table>";
    const blocks = studyHtmlToBlocks(html);
    expect(blocks).toEqual([{ type: "table", rows: [["TSH &lt; 0.1 &amp; T<sub>4</sub>", "a <i>b</i> &gt; c", "plain &amp; 103"]], rich: true }]);
    for (const value of (blocks[0] as TableBlock).rows[0]) expect(inspectRichText(value), value).toEqual({ html: value, escaped: false });
    expect(studyHtmlToPlainText(html)).toBe("TSH < 0.1 & T₄ | a b > c | plain & 103");
  });

  it("leaves numbers and notation written plainly as they are, in a plain table", () => {
    for (const inner of ["103/µL", "130 mmol/L", "10³/µL", "10^3/µL", "10⁻³ mol/L", "H₂O", "2nd", "Na+ and K+"]) {
      expect(studyHtmlToBlocks(cell(inner)), inner).toEqual([{ type: "table", rows: [[inner]] }]);
      expect(studyHtmlToPlainText(cell(inner)), inner).toBe(inner);
    }
    // Formatting with nothing inside it, or closed where its cell ends, carries nothing past it.
    expect(studyHtmlToBlocks(cell("<b></b>103"))).toEqual([{ type: "table", rows: [["103"]] }]);
    expect(studyHtmlToBlocks("<table><tr><td><sup> </sup></td><td>103</td></tr></table>")).toEqual([{ type: "table", rows: [["", "103"]] }]);
    expect(studyHtmlToBlocks("<table><tr><td><b>x</td><td>y</b></td></tr></table>")).toEqual([{ type: "table", rows: [["<b>x</b>", "y"]], rich: true }]);
  });

  it("writes sub- and superscripts in one line of text as raised or lowered characters, or marks them", () => {
    for (const [html, plain] of [
      ["10<sup>3</sup>/µL", "10³/µL"], ["10<sup>−3</sup> mol/L", "10⁻³ mol/L"], ["Ca<sup>2+</sup> and HCO<sub>3</sub><sup>-</sup>", "Ca²⁺ and HCO₃⁻"],
      ["H<sub>2</sub>O", "H₂O"], ["t<sub>1/2</sub>", "t₁/₂"], ["2<sup>n</sup> gametes", "2ⁿ gametes"], ["10<sup> 6 </sup>", "10⁶"],
      // Where no raised or lowered character exists, the meaning is kept with ^( ) or _( ).
      ["C = C<sub>0</sub>e<sup>-kt</sup>", "C = C₀e^(-kt)"], ["Glucose<sup>a</sup>", "Glucose^(a)"], ["10<sup>0.5</sup>", "10^(0.5)"], ["5<sub>2a</sub>", "5_(2a)"],
      // Words that read the same either way stay as written.
      ["the 2<sup>nd</sup> dose", "the 2nd dose"], ["Drug<sup>®</sup>", "Drug®"], ["V<sub>max</sub> and HbA<sub>1c</sub>", "Vmax and HbA1c"], ["103 and 10³", "103 and 10³"],
    ]) expect(studyHtmlToPlainText(html), html).toBe(plain);
  });

  it("keeps a tag inside itself once, as a browser shows it, so repeated tags cannot grow what AXOM keeps", () => {
    expect(studyHtmlToBlocks("<b>a<b>b</b>c</b> d")).toEqual([{ type: "rich_text", html: "<b>abc</b> d" }]);
    expect(studyHtmlToBlocks(cell("<sup><sup>3</sup></sup>"))).toEqual([{ type: "table", rows: [["<sup>3</sup>"]], rich: true }]);
    // Bold opened 5,000 times and never closed, then 5,000 paragraphs: each paragraph reopens one tag, not 5,000.
    const repeated = studyHtmlToBlocks(`${"<b>".repeat(5000)}${"<p>x</p>".repeat(5000)}`);
    expect(repeated).toHaveLength(5000);
    expect(repeated.every(block => block.type === "rich_text" && block.html === "<b>x</b>")).toBe(true);
    // Formatting nested deep with nothing inside it is dropped in one pass, in a paragraph and in a cell.
    expect(studyHtmlToBlocks(`${"<i>".repeat(20000)}${"</i>".repeat(20000)}x`)).toEqual([{ type: "text", text: "x" }]);
    expect(studyHtmlToBlocks(cell(`${"<u>".repeat(20000)}${"</u>".repeat(20000)}x`))).toEqual([{ type: "table", rows: [["x"]] }]);
  });

  it("holds a table with another table inside a cell, and keeps that table's words apart", () => {
    const notes = new Set<StudyTableNote>();
    const html = "<table><tr><td>A<table><tr><td>10</td><td>3</td></tr><tr><td>Na</td></tr></table>B</td><td>C</td></tr></table>";
    expect(studyHtmlToBlocks(html, notes)).toEqual([{ type: "table", rows: [["A 10 3 Na B", "C"]] }]);
    expect([...notes]).toEqual(["nested-table"]);
    // Formatting in the inner table stays with the cell it sits in.
    const inner = "<table><tr><td>Count<table><tr><td>10<sup>3</sup>/µL</td></tr></table></td></tr></table>";
    const formatted = new Set<StudyTableNote>();
    expect(studyHtmlToBlocks(inner, formatted)).toEqual([{ type: "table", rows: [["Count 10<sup>3</sup>/µL"]], rich: true }]);
    expect([...formatted]).toEqual(["nested-table"]);
    expect(studyHtmlToPlainText(inner)).toBe("Count 10³/µL");
    expect(studyTableNoteMessage("nested-table", "choice B")).toBe(
      "A table in the choice B has another table inside one of its cells, which AXOM shows as words in that cell. Compare it with the page.",
    );
  });

  it("keeps words apart where a paragraph, block, list item, rule or line break ends inside a cell or caption", () => {
    for (const [inner, plain] of [
      ["103", "103"], ["10<br>3", "10 3"], ["10<div>3</div>", "10 3"], ["<p>10</p><p>3</p>", "10 3"],
      ["<ul><li>10</li><li>3</li></ul>", "10 3"], ["<ol><li>10</li><li>3</li></ol>", "10 3"], ["10<hr>3", "10 3"], ["<h4>10</h4>3", "10 3"],
    ]) {
      const notes = new Set<StudyTableNote>();
      expect(studyHtmlToBlocks(cell(inner), notes), inner).toEqual([{ type: "table", rows: [[plain]] }]);
      expect(studyHtmlToPlainText(cell(inner)), inner).toBe(plain);
      expect(notes.size, inner).toBe(0);
    }
    expect(studyHtmlToBlocks(cell("<p>10<sup>3</sup></p><p>4</p>"))).toEqual([{ type: "table", rows: [["10<sup>3</sup> 4"]], rich: true }]);
    expect(studyHtmlToBlocks("<table><caption>Per<br>10<sup>3</sup> cells</caption><tr><td>a</td></tr></table>"))
      .toEqual([{ type: "table", caption: "Per 10³ cells", rows: [["a"]] }]);
    // A block inside a nested table keeps its words apart too.
    expect(studyHtmlToBlocks("<table><tr><td>A<table><tr><td><p>10</p><p>3</p></td></tr></table></td></tr></table>"))
      .toEqual([{ type: "table", rows: [["A 10 3"]] }]);
  });

  it("holds a formula, drawing, embedded page, picture, struck-through words or a noscript's words it does not show, and keeps script and style out silently", () => {
    for (const html of [
      "<p>Rate = <math><mi>k</mi><msup><mi>x</mi><mn>2</mn></msup></math></p>",
      "<noscript><img src=\"x.png\"></noscript><p>Text</p>",
      "<p>See the curve.</p><svg viewBox=\"0 0 10 10\"><text x=\"1\" y=\"5\">peak</text></svg>",
      "<p>Exhibit:</p><iframe src=\"exhibit.html\"></iframe>",
      "<p>Exhibit:</p><object data=\"exhibit.pdf\"></object>",
      "<p>See <img src=\"ecg.png\" alt=\"ECG\"> below.</p>",
      "<p>The answer is <s>B</s> C.</p>",
      "<p>The answer is <del>B</del> C.</p>",
      cell("10<math><msup><mn>3</mn></msup></math>"),
    ]) {
      const notes = new Set<StudyTableNote>();
      studyHtmlToBlocks(html, notes);
      expect([...notes], html).toEqual(["unshown-markup"]);
      const inLine = new Set<StudyTableNote>();
      studyHtmlToPlainText(html, inLine);
      expect([...inLine], html).toEqual(["unshown-markup"]);
    }
    // Their markup is never shown as words.
    expect(studyHtmlToPlainText("<p>See the curve.</p><svg><text>peak</text></svg>")).toBe("See the curve.");
    for (const html of [
      "<script>var shown = 1;</script><p>Text</p>",
      "<style>td { color: red }</style><p>Text</p>",
      "<template><math><mn>1</mn></math></template><p>Text</p>",
      "<template><noscript>Words</noscript></template><p>Text</p>",
      "<noscript>  </noscript><p>Text</p>",
      "<p><mark>Text</mark> and <span>more</span>, <ins>added</ins></p>",
    ]) {
      const notes = new Set<StudyTableNote>();
      studyHtmlToBlocks(html, notes);
      expect(notes.size, html).toBe(0);
    }
    expect(studyTableNoteMessage("unshown-markup", "explanation")).toBe(
      "The explanation has a formula, drawing, embedded page, picture, struck-through words or words for a browser without scripts that AXOM does not show as the page does. Compare it with the page.",
    );
  });

  it("keeps notation in a table's caption and in a table too large to lay out", () => {
    expect(studyHtmlToBlocks("<table><caption>Per 10<sup>3</sup> cells</caption><tr><td>a</td></tr></table>")).toEqual([{ type: "table", caption: "Per 10³ cells", rows: [["a"]] }]);
    const notes = new Set<StudyTableNote>();
    const row = Array.from({ length: 60 }, (_, index) => `<td colspan="1000">v${index}</td>`).join("");
    const blocks = studyHtmlToBlocks(`<table><tr>${row}</tr><tr><td>10<sup>3</sup>/µL</td></tr></table>`, notes);
    expect(blocks.at(-1)).toEqual({ type: "text", text: "10³/µL" });
    expect([...notes]).toEqual(["table-too-large"]);
  });
});
