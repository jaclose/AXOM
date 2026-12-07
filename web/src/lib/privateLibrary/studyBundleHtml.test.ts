// @vitest-environment node
// Invented markup only. No study page content is used here.
import { describe, expect, it } from "vitest";
import { decodeEntities, studyHtmlToBlocks, studyHtmlToPlainText } from "./studyBundleHtml";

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
    expect(studyHtmlToPlainText("<p>Na<sup>+</sup> &amp; K<sup>+</sup></p><table><tr><td>x</td><td>y</td></tr></table>")).toBe("Na+ & K+\nx | y");
    expect(studyHtmlToPlainText(null)).toBe("");
  });
});
