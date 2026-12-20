// Test support, not app code: invented table cell start tags and the spans
// Chromium reads from each (`cell.rowSpan` and `cell.colSpan`). The unit tests
// check that AXOM reads the same, and e2e/study-page-table-spans.spec.ts checks
// that Chromium still does. A case without `spans` is a tag a browser does not
// read as a cell's at all.

export interface StudyCellSpanCase { tag: string; spans?: { rowSpan: number; columnSpan: number } }

const reads = (tag: string, rowSpan: number, columnSpan = 1): StudyCellSpanCase => ({ tag, spans: { rowSpan, columnSpan } });
const held = (tag: string): StudyCellSpanCase => ({ tag });

export const STUDY_CELL_SPAN_CASES: readonly StudyCellSpanCase[] = [
  // Plain digits, the control for every spelling below.
  reads("<td rowspan=2>", 2), reads("<td rowspan=\"2\">", 2), reads("<td ROWSPAN='2'>", 2), reads("<td colspan=2>", 1, 2),
  // Character references: decimal or hexadecimal, any number of leading zeros, with or without the semicolon.
  reads("<td rowspan=\"&#50;\">", 2), reads("<td ROWSPAN='&#x32;'>", 2), reads("<td rowspan='&#32;2'>", 2), reads("<td colspan='&#50;'>", 1, 2),
  reads("<td rowspan=\"&#X32;\">", 2), reads("<td rowspan=\"&#000000000050;\">", 2), reads("<td rowspan=\"&#x0000000032;\">", 2),
  reads("<td rowspan=\"&#50\">", 2), reads("<td rowspan=&#50;>", 2), reads("<td rowspan=&#50>", 2), reads("<td rowspan=\"&#50x\">", 2),
  reads("<td rowspan=\"&#x32px\">", 2), reads("<td rowspan=\"&#50;&#46;5\">", 2), reads("<td rowspan=\"&#49;&#48;\">", 10), reads("<td rowspan=\"1&#48;\">", 10),
  reads("<th rowspan=\"&#50;\" colspan=\"&#x32;\">", 2, 2),
  // Spaces and signs written as references: tab, line feed, form feed and carriage return are spaces; "+" is a sign.
  reads("<td rowspan=\"&#x9;2\">", 2), reads("<td rowspan=\"&#10;2\">", 2), reads("<td rowspan=\"&#12;2\">", 2), reads("<td rowspan=\"&#13;2\">", 2),
  reads("<td rowspan=\"&Tab;2\">", 2), reads("<td rowspan=\"&NewLine;2\">", 2), reads("<td rowspan=\"&plus;2\">", 2), reads("<td rowspan=\"&#43;2\">", 2),
  reads("<td rowspan=\"&#x2B;&#x32;\">", 2),
  // Zero: a row span of 0 runs to the end of its row group; a column span of 0 is one column. Ceilings stay.
  reads("<td rowspan=\"&#48;\">", 0), reads("<td rowspan=\"&#45;0\">", 0), reads("<td colspan=\"&#48;\">", 1),
  reads("<td colspan=\"&#50;&#48;&#48;&#48;\">", 1, 1000), reads("<td rowspan=\"&#55;&#48;&#48;&#48;&#48;\">", 65534),
  // No number at all, so one row: other spaces, negatives, malformed or out-of-range references, other characters.
  reads("<td rowspan=\"&#11;2\">", 1), reads("<td rowspan=\"&#160;2\">", 1), reads("<td rowspan=\"&nbsp;2\">", 1), reads("<td rowspan=\"&shy;2\">", 1),
  reads("<td rowspan=\"&#173;2\">", 1), reads("<td rowspan=\"&#45;2\">", 1), reads("<td rowspan=\"&#;2\">", 1), reads("<td rowspan=\"&#x;2\">", 1),
  reads("<td rowspan=\"&#xZ2;\">", 1), reads("<td rowspan=\"&#0;2\">", 1), reads("<td rowspan=\"&#x110032;\">", 1), reads("<td rowspan=\"&#xD832;\">", 1),
  reads("<td rowspan=\"&amp;#50;\">", 1), reads("<td rowspan=\"&#38;#50;\">", 1), reads("<td rowspan=\"&#x3g\">", 1),
  reads("<td rowspan=\"&#99999999999999999999;\">", 1), reads("<td rowspan=\"&#128;\">", 1), reads("<td rowspan=\"&#65298;\">", 1),
  reads("<td rowspan=\"&two;\">", 1), reads("<td rowspan=\"&sup2;\">", 1), reads("<td rowspan=\"&plus2;\">", 1), reads("<td rowspan=\"&Tab2\">", 1),
  // Names and values as a browser splits them: the first of a name wins, and a quote inside a name belongs to it.
  reads("<td rowspan=2 rowspan=3>", 2), reads("<td rowspan=\"&#51;\" rowspan=2>", 3), reads("<td title\"rowspan=2\">", 1),
  reads("<td x\u00a0rowspan=2>", 1), reads("<td =rowspan=2>", 1), reads("<td rowspan==2>", 1), reads("<td rowspan = \"2\">", 2),
  reads("<td/rowspan=2>", 2), reads("<td rowspan=2/>", 2), reads("<td data-rowspan=3 rowspan=2>", 2), reads("<td rowspan=\"2\"colspan=\"2\">", 2, 2),
  reads("<td rowspan='2'3>", 2), reads("<td \"x\"=1 rowspan=2>", 2), reads("<td rowspan=2\"3>", 2),
  // A quote opens a value only right after "=", so these tags end at the first ">" and the span is words in the cell.
  reads("<td title\"x>y\" rowspan=2>", 1), reads("<td title=a'b>c' rowspan=2>", 1),
  // Another element's name, not a cell's.
  held("<td-x rowspan=2>"), held("<td\u00a0rowspan=2>"),
  // APEX SENTINEL STUDY-SPAN-DOM-PARITY: plain values, and characters a browser does not count as spaces.
  reads("<td>", 1), reads("<td RowSpan=3>", 3), reads("<td rowspan=\"\">", 1), reads("<td rowspan>", 1), reads("<td rowspan=0>", 0),
  reads("<td colspan=0>", 1), reads("<td rowspan=-0>", 0), reads("<td rowspan=-2>", 1), reads("<td rowspan=+2>", 2), reads("<td rowspan=2px>", 2),
  reads("<td rowspan=2.5>", 2), reads("<td rowspan=99999999>", 65534), reads("<td colspan=99999999>", 1, 1000), reads("<td rowspan=\" \t\n2 \">", 2),
  reads("<td title=\"rowspan=2\">", 1), reads("<td title=\"&#114;owspan=2\">", 1), reads("<td title=\"&#50;\" rowspan=3>", 3),
  reads("<td rowspan\u00a0=2>", 1), reads("<td rowspan=\u00a02>", 1), reads("<td rowspan=\"\u00a02\">", 1), reads("<td rowspan\ufeff=2>", 1),
  reads("<td rowspan\u000b=2>", 1), reads("<td title=\"x\"\u00a0rowspan=2>", 1), reads("<td title=a\u00a0rowspan=2>", 1),
  reads("<td rowspan=2\u00a0colspan=3>", 2), reads("<td title=a\u000crowspan=2>", 2), reads("<td rowspan=2\u000ccolspan=3>", 2, 3),
];
