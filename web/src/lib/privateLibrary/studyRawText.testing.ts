// Test support, not app code: invented study page markup with a script, style,
// embedded page, noscript or comment, some of it malformed or never ended, and
// the words Chromium shows for it (`innerText`, spaces joined). The unit tests
// check that AXOM shows the same words, and e2e/study-page-table-spans.spec.ts
// checks that Chromium still does. `held` names what holds the question:
// "unshown-markup" where a page may show words AXOM leaves out, and
// "unclosed-markup" where markup that never ends hides the words after it.
import type { StudyTableNote } from "./studyBundleHtml";

export interface StudyRawTextCase { html: string; shown: string; held?: readonly StudyTableNote[] }

export const STUDY_RAW_TEXT_CASES: readonly StudyRawTextCase[] = [
  // A tag AXOM knows, written inside a script, style, noscript or embedded page, opens nothing.
  { html: "<p>Before</p><script>var tag = \"<svg>\";</script><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><style>/* <math> */ td { color: red }</style><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><style>/* <style> */ td { color: red }</style><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><iframe><svg></iframe><p>After words</p>", shown: "Before After words", held: ["unshown-markup"] },
  // A page that reads its markup with scripts off, as the study page AXOM was built for does, shows a noscript's words.
  { html: "<p>Before</p><noscript><style>x</noscript><p>After words</p>", shown: "Before After words", held: ["unshown-markup"] },
  { html: "<p>Before</p><noscript>Words</noscript><p>After words</p>", shown: "Before After words", held: ["unshown-markup"] },
  { html: "<p>Before</p><noscript></noscript><p>After words</p>", shown: "Before After words" },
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
  // Never closed, or closed by an end tag that never ends: the rest belongs to it, as a browser reads it.
  { html: "<p>Before</p><script>var a = 1;<p>Never shown</p>", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><style>p {}</style", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><noscript><p>Never shown</p>", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><iframe><p>Never shown</p>", shown: "Before", held: ["unclosed-markup", "unshown-markup"] },
  { html: "<p>Before</p><script><!-- x <script> y", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><script>x</script After words", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><script>x</script/ After words", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><style>x</style title=\"a>b After words", shown: "Before", held: ["unclosed-markup"] },
  // With nothing but spaces after it, nothing is hidden.
  { html: "<p>Before</p><script>", shown: "Before" },
  { html: "<p>Before</p><style>   ", shown: "Before" },
  { html: "<p>Before</p><script>x</script ", shown: "Before" },
  // A comment ends at once as "<!-->" or "<!--->", otherwise at its first "-->" or "--!>".
  { html: "Dose <!-- old: 5 mg --> 10 mg daily", shown: "Dose 10 mg daily" },
  { html: "<p>Before</p><!--><p>Shown</p><!-- c --><p>After words</p>", shown: "Before Shown After words" },
  { html: "<p>Before</p><!---><p>Shown</p><!-- c --><p>After words</p>", shown: "Before Shown After words" },
  { html: "<p>Before</p><!-- a --!><p>Shown</p><!-- c --><p>After words</p>", shown: "Before Shown After words" },
  { html: "<p>Before</p><!--<!-->Shown<p>After words</p>", shown: "Before Shown After words" },
  { html: "<p>Before</p><!----><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!----!><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!---x--><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!-- a ---><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!-- a -- b --><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!-- <!-- nested --><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!-- a --!--><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!-- a --!-><p>Hidden</p><!-- c --><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!---!><p>Hidden</p>--><p>After words</p>", shown: "Before After words" },
  { html: "<p>Before</p><!-- a - -><p>Hidden</p>--><p>After words</p>", shown: "Before After words" },
  // A comment that never ends hides the rest, as a browser reads it.
  { html: "<p>Before</p><!-- note <p>Never shown</p>", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><!---", shown: "Before", held: ["unclosed-markup"] },
  { html: "<p>Before</p><!--", shown: "Before" },
  { html: "<p>Before</p><!--   ", shown: "Before" },
];

/**
 * Markup a browser reads as a comment, or as a tag that never ends, which AXOM
 * keeps as written: to AXOM a "<" starts only a comment or a tag it knows that
 * ends. The study page AXOM was built for shows a field without formatting tags
 * as written too, so its words stay. `chromium` is what Chromium shows instead.
 */
export const STUDY_AS_WRITTEN_CASES: readonly { html: string; shown: string; chromium: string }[] = [
  { html: "Ratio <2 and x<y", shown: "Ratio <2 and x<y", chromium: "Ratio <2 and x" },
  { html: "<p>Before</p><!DOCTYPE html><p>After words</p>", shown: "Before <!DOCTYPE html> After words", chromium: "Before After words" },
  { html: "<p>Before</p><?xml version=\"1.0\"?><p>After words</p>", shown: "Before <?xml version=\"1.0\"?> After words", chromium: "Before After words" },
  { html: "<p>Before</p></ x><p>After words</p>", shown: "Before </ x> After words", chromium: "Before After words" },
  { html: "<p>Before</p><![CDATA[x]]><p>After words</p>", shown: "Before <![CDATA[x]]> After words", chromium: "Before After words" },
  { html: "<p>Before</p><b class=\"x After words", shown: "Before <b class=\"x After words", chromium: "Before" },
  { html: "<p>Before</p><p After words", shown: "Before <p After words", chromium: "Before" },
];
