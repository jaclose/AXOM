// Test support, not app code: invented study page markup whose script, style,
// embedded page or noscript holds words that look like tags, and the words
// Chromium shows for it (`innerText`, spaces joined). The unit tests check that
// AXOM shows the same words, and e2e/study-page-table-spans.spec.ts checks that
// Chromium still does. A case marked `held` holds its question, because the page
// shows an embedded page there that AXOM does not.

export interface StudyRawTextCase { html: string; shown: string; held?: true }

export const STUDY_RAW_TEXT_CASES: readonly StudyRawTextCase[] = [
  // A tag AXOM knows, written inside a script, style, noscript or embedded page, opens nothing.
  { html: "<p>Before</p><script>var tag = \"<svg>\";</script><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><style>/* <math> */ td { color: red }</style><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><style>/* <style> */ td { color: red }</style><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><noscript><style>x</noscript><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><iframe><svg></iframe><p>After words</p>", shown: "Before After words", held: true },
  // The end tag: any letter case, with attributes or "/", and only the element's own name.
  { html: "<p>Before</p><SCRIPT>if (a < b && c > d) {}</SCRIPT title=\"x>y\"><p>After words</p>", shown: "Before After words" },
  { html: "<script>x</script/><p>After words</p>", shown: "After words" },
  { html: "<script>x</script\n  data-x='1' ><p>After words</p>", shown: "After words" },
  { html: "<p>Before</p><script>var x = \"</scripts>\"; var y = 1;</script><p>After words</p>", shown: "Before After words" },
  { html: "<script>var t = \"</script>\";</script><p>After words</p>", shown: "\"; After words" },
  // After "<!--" in a script, "<script" opens a part only "</script" closes, and "-->" ends both.
  { html: "<p>Before</p><script><!-- document.write(\"<script>inner</script>\"); --></script><p>After words</p>", shown: "Before After words" },
  { html: "<script><!-- a --> <script> </script><p>After words</p>", shown: "After words" },
  { html: "<script><!--<script>--></script><p>Hidden</p></script><p>After words</p>", shown: "Hidden After words" },
  { html: "<script><!-- x </script><p>After words</p>", shown: "After words" },
  // Never closed: the rest of the markup belongs to the script or style, as on the page.
  { html: "<p>Before</p><script>var a = 1;<p>Never shown</p>", shown: "Before" },
  { html: "<p>Before</p><style>p {}</style", shown: "Before" },
];
