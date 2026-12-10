// @vitest-environment jsdom
// Invented markup only. The question screen draws a study page's merged table
// cells as one cell each, so every value lands in the column the page shows it in.
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { PackageQuestion } from "../question-content/package";
import { QuestionBlocks } from "../../components/questions/QuestionContent";
import { studyHtmlToBlocks } from "./studyBundleHtml";

const content = { id: "invented-q", assets: [], stem: [] } as unknown as PackageQuestion;

/** Each drawn row as its cells: tag, words, and any span over one ("r2" two rows, "c2" two columns). */
function drawn(html: string): string[][] {
  const { container } = render(<QuestionBlocks blocks={studyHtmlToBlocks(html)} content={content} mode="question" />);
  const span = (cell: Element, name: string, mark: string) => Number(cell.getAttribute(name) ?? 1) > 1 ? ` ${mark}${cell.getAttribute(name)}` : "";
  return [...container.querySelectorAll("tr")].map(row => [...row.children].map(cell =>
    `${cell.tagName.toLowerCase()}:${cell.textContent}${span(cell, "rowspan", "r")}${span(cell, "colspan", "c")}`));
}

afterEach(cleanup);

describe("a study page table on the question screen", () => {
  it("draws a cell that spans rows once, and the next row's values beside it", () => {
    expect(drawn("<table><tr><th>Patient</th><th>Test</th><th>Value</th></tr><tr><td rowspan=\"2\">A</td><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>")).toEqual([
      ["th:Patient", "th:Test", "th:Value"],
      ["td:A r2", "td:Na", "td:130"],
      ["td:K", "td:5.8"],
    ]);
  });

  it("draws a header and a value that span columns once, with the values after them in place", () => {
    expect(drawn("<table><tr><th>Test</th><th colspan=\"2\">Days 1-2</th><th>Unit</th></tr><tr><td>Na</td><td colspan=\"2\">130</td><td>mEq/L</td></tr><tr><td>K</td><td>5.8</td><td>6.1</td><td>mEq/L</td></tr></table>")).toEqual([
      ["th:Test", "th:Days 1-2 c2", "th:Unit"],
      ["td:Na", "td:130 c2", "td:mEq/L"],
      ["td:K", "td:5.8", "td:6.1", "td:mEq/L"],
    ]);
  });

  it("draws a header of two rows in the body, so its merged cells stay inside one row group", () => {
    expect(drawn("<table><thead><tr><th rowspan=\"2\">Patient</th><th colspan=\"2\">Serum</th></tr><tr><th>Na</th><th>K</th></tr></thead>"
      + "<tbody><tr><td>A</td><td>130</td><td>5.8</td></tr></tbody></table>")).toEqual([
      ["td:Patient r2", "td:Serum c2"],
      ["td:Na", "td:K"],
      ["td:A", "td:130", "td:5.8"],
    ]);
  });

  it("draws sub- and superscripts in table cells as formatting, also in a merged cell, and a literal 103 as written", () => {
    const { container } = render(<QuestionBlocks blocks={studyHtmlToBlocks("<table><tr><td rowspan=\"2\">10<sup>3</sup>/µL</td><td>H<sub>2</sub>O</td></tr><tr><td>103</td></tr></table>")} content={content} mode="question" />);
    const cells = [...container.querySelectorAll("td")];
    expect(cells.map(cell => [cell.textContent, cell.querySelector("sup")?.textContent, cell.querySelector("sub")?.textContent, cell.getAttribute("rowspan")])).toEqual([
      ["103/µL", "3", undefined, "2"],
      ["H2O", undefined, "2", null],
      ["103", undefined, undefined, null],
    ]);
  });

  it("draws row headers that span rows as header cells", () => {
    expect(drawn("<table><tr><th>Group</th><th>Test</th><th>Value</th></tr><tr><th rowspan=\"2\">Serum</th><td>Na</td><td>130</td></tr><tr><td>K</td><td>5.8</td></tr></table>")).toEqual([
      ["th:Group", "th:Test", "th:Value"],
      ["th:Serum r2", "td:Na", "td:130"],
      ["td:K", "td:5.8"],
    ]);
  });
});
