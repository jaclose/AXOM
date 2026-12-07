---
tags:
  - axom/feature
authority: canonical
---
# Question content: ordered blocks, the import package, the DOCX template

**Purpose:** A question is more than a string and a picture. A stem, a choice or an
explanation is an ordered list of blocks (text, table, image, equation), so a lab table
sits between the vignette and the prompt, where the source put it. The same content
travels as an import package and can be written by hand in a Word template.

**Status (2026-10-08):** The actual QBank calls `extractPdfBank` and `saveBank`.
Tagged PDFs open a paged review with course/week filing and an explicit answer-verification
step. Only ready questions enter practice. `QuestionRecord.content` retains ordered blocks;
attachment asset IDs and roles retain every image, including restricted answer slides.
Tutor, exam layouts and question detail use the shared renderer and visibility rules.
The three private GOER PDFs were exercised in the actual app: 32 verified questions,
three sets, nine stem tables and three figures survived reload; 15 keys remained held.
Source files and browser artifacts stay outside Git. Recheck later parser and
batch-review claims against the current adapter before using them as release evidence.

| Responsibility | Files |
| --- | --- |
| Blocks, rich text rule, plain-text reading | `web/src/lib/question-content/blocks.ts` |
| Actual import review and shared rendering | `components/questions/BankImportReview.tsx`, `QuestionContent.tsx` |
| Workspace validation and portable restore | `workspaceContent.ts`, `questions.ts`, `backup.ts` |
| Which image may be shown when | `web/src/lib/question-content/visibility.ts` |
| Package types, flags, issues, filing | `web/src/lib/question-content/package.ts` |
| Reading, version gate, canonical writing | `web/src/lib/question-content/packageJson.ts` |
| Checks and the preview's counts | `web/src/lib/question-content/validate.ts` |
| The strings older code reads | `web/src/lib/question-content/legacyFields.ts` |
| DOCX markers and the marked-body reader | `docx/markers.ts`, `docx/parseMarkedBody.ts` |
| Reading a `.docx`: ZIP, XML, body walk, equations | `docx/zip.ts`, `docx/xml.ts`, `docx/readDocxBody.ts`, `docx/omml.ts` |
| `.docx` in, questions and picture files out | `docx/docxToQuestions.ts` |
| Bridge from the existing text parser (anchors) | `fromDrafts.ts` |
| The existing PDF import as package questions | `pdf/pdfToQuestions.ts` |
| A tagged PDF: pages from pdf.js, the tagged reader, sets of questions, the converter | `pdf/loadTaggedPdf.ts`, `pdf/taggedPdf.ts`, `pdf/parts.ts`, `pdf/taggedPdfToQuestions.ts` |
| A tagged PDF file in the browser: questions and their picture files | `pdf/taggedPdfInBrowser.ts`, `pdf/renderPlan.ts` |
| A chosen PDF into a package with a verdict for every question | `pdf/extractPdfBank.ts` |
| Saving a package, each set of the source in turn, with a plain account of the outcome | `bankImport.ts` |
| The whole import in a browser, development only | `web/harness/pdf-import.html`, `web/src/harness/pdfImportHarness.ts`, `web/e2e/pdf-import-harness.spec.ts` |
| Ready, needs review or unresolved, with reasons | `readiness.ts` |
| A package into the canonical import and save | `toReviewedImport.ts` |
| Building and saving a real bank on this machine, counts only | `pdf/buildBank.local.test.ts`, `pdf/persistBank.local.test.ts` |
| Picture kind, size, checksum | `assets.ts` |
| Counts-only harness for local files | `docx/inspect.local.test.ts` |
| Fixtures and what may be committed | [`fixtures/qbank/`](../../fixtures/qbank/README.md) |
| Template and its builder | `docs/templates/AXOM_QBANK_IMPORT_TEMPLATE.docx`, `scripts/qbank/build-fixtures.mjs` |

Parent contract: [questions](questions.md). Filing by module and week:
[course engine](course-engine.md). Import scope and the image and table rules this
implements: [import engine specification](../UNIVERSAL-QUESTION-IMPORT-ENGINE.md), section 15.
Storage and schema: [data model](../architecture/data-model.md).

## Decisions (JD, 2026-10-08)

1. The Course Engine and `QuestionSet.scope` are the only hierarchy. A package's course,
   term and week are filing hints for it, never a second one.
2. `content?` on `QuestionRecord` is approved as one optional field, schema 34. Codex
   makes the `questions.ts` edit.
3. Wider attachment roles are approved, with old data still reading correctly and no
   answer leak. Not before the owner of the shared file is ready.
4. Codex owns the wiring into `ImportPanel`, `MassImport`, `ExamRunner` and the other
   active question bank files. This module supplies tested functions and no UI.
5. Reading a marked answer in a PDF page (a green tick) is Codex's work in
   `pdfMarkedAnswers.ts`. Nothing here detects it.
6. An answer that is ambiguous stays unresolved and asks for review. It is never
   saved as the key.
7. Only a doubt that bears on answering or marking a question keeps it out of scored
   practice: an answer that is not verified, essential content that is missing, doubt over
   which question or set something belongs to, a picture the question needs that could not
   be tied to it, anything that could give the answer away. A formatting difference, a
   filing note that can be put right, or an oddity of type is advisory. An inferred answer
   is never verified.
8. A source file stays one source. It may hold several sets of questions, and each set
   keeps its own numbering and provenance. Sets are never flattened into one run of numbers
   to get round a repeated number.

For a prepared library, `source-mark-verified` records a choice whose mark was checked
against the original answer slide. It requires an attached `answer_reveal` image with
its source file, page and SHA-256 checksum. The mark remains distinct from a printed
key and a person's review. An unchecked extraction remains `answer-reveal-slide` and
is held. Source conflicts and missing essential content still hold the question.
Student-authored answer sources use a visible `student_source` advisory while
remaining eligible for practice when their answer mark has been checked.
`source_nonkey_discrepancy` keeps a documented source error visible when it
does not change which marked choice can be scored; doubts about the key remain
blocking `source_inconsistency` flags.

**Image visibility** (`visibility.ts`, every role tested in every mode):

| Role | While answering | After answering (tutor) | Review |
| --- | --- | --- | --- |
| `question`, `stem`, `choice` | shown | shown | shown |
| `explanation`, `answer_reveal`, `reference` | hidden | shown | shown |
| `source_page` | hidden | hidden | shown |

A role the table does not name is hidden everywhere. A reference image is hidden while
answering because an imported answer sheet could be filed as one; trusted lab values are
a separate exam tool, not an asset.

### Source identity and answer review

Question detail, tutor, simulator, Examplify and completed-session review display the
supplied bank/byline, source filename and available source question/page identifiers.
The interface wraps the supplied text rather than inferring an author or shortening
the source identity. Explanation figures and source slides retain their distinct
labels and the visibility rules above. A completed session's Slides view keeps full
source pages available without revealing them during a live question.

Enlarged figures use the shared zoom/pan viewer and retain any authored crop. Its
portal stays inside the original fullscreen container for that viewing session;
keyboard events, including Escape, stay within the dialog instead of answering or
closing the quiz behind it. The default modal behavior is unchanged elsewhere.

Choice-by-choice teaching counts only nonblank entries in `choiceRationales`. A
main explanation or authored option table is never inferred into that separate
field's coverage. Missing separate entries are labelled neutrally and do not imply
that an otherwise complete source explanation is pending review.

## The model

- **Blocks:** `text`, `rich_text`, `image`, `table`, `equation`, `divider`, `callout`.
  Table cells are text, never numbers, so "0.50", "↑↑" and "12 mg/dL" survive as written.
  Rich text keeps `b strong i em u sub sup br` and turns every other angle bracket into
  visible text: nothing is deleted and nothing can run.
- **Choices** hold blocks too. Two forms, both supported: a table inside each choice, or
  one shared `choiceTable` whose `rowKeys` name the choice of each row.
  Prepared packages preserve two to ten labeled choices when the source uses A–J.
- **Assets** are named by id from a block. Bytes are never in the questions file. Each has
  a role: `question`, `stem`, `choice`, `explanation`, `answer_reveal`, `reference`,
  `source_page`; and a derivation: `embedded`, `region-render`, `page-render`, `authored`.
- **Flags** record a problem beside the question and never change it:
  `source_inconsistency`, `source_nonkey_discrepancy`, `missing_explanation`, `possible_duplicate`,
  `answer_reveal_asset`, `media_association_uncertain`, `table_parse_uncertain`,
  `missing_required_media`.
- **Provenance** says how each question was made and from which file.

## Invariants

1. **Source wording is not repaired.** No trimming, re-casing or correcting. A wrong key,
   a ragged table or a misplaced picture is reported and left as it is.
2. **Order is content.** Blocks keep the order of the source through import, save,
   export and re-import.
3. **Nothing disappears quietly.** A field, block, flag or picture AXOM cannot accept
   produces an issue the import preview shows.
4. **An answer-marked copy is never shown while a question is open.** Nor is an
   explanation figure. The rule is `isAssetVisible` and every player must use it. A
   reveal marking on either the placement or the asset wins.
5. **A picture in a stem or a choice is required.** If it is missing, that question
   cannot be run; the rest of the bank still imports.
6. **Older code keeps working.** `QuestionRecord.stem`, `options[].text` and
   `explanation` stay; they are the plain-text reading of the blocks.
7. **The workspace schema stays 34.** Blocks reach the record as one optional field.

## The package

```
<bank>/
  manifest.json    schemaVersion, course {name, term, week}, bank {id, title, discipline},
                   source {filename, sourceWeekDeclared, axomAssignedWeek, ...}
  questions.json   schemaVersion, bankId, questions[]
  assets/          the picture files the questions name
```

`sourceWeekDeclared: false` means the week is how AXOM files the bank, not something
the source says. A question may state its own filing; otherwise it takes the manifest's.
`schemaVersion` starts at 1. A newer package is refused with a reason; an older one is
lifted through `MIGRATIONS` in `packageJson.ts`. Writing is canonical: fixed key order,
one table row per line, so a re-export of an unchanged bank is the same text.

An error with no question stops the import. An error on a question stops that question.
Warnings and notes are shown and never block.

## The DOCX template

A marker is a paragraph holding only a name in square brackets. Parsing rests on these
words and on the order of the document body, never on fonts or styles.

| Marker | Meaning |
| --- | --- |
| `QUESTION` or `QUESTION 9` | Optional line that opens a question and gives its number |
| `[AXOM META]` | `Name: value` lines: Course, Term, Week, Bank, Discipline, Topic, Subtopic, Source, Id, Number |
| `[STEM]`, `[STEM CONTINUED]` | Stem content. Each starts a new block of text |
| `[TABLE]` | The next thing is a Word table. `[TABLE: no header]`, `[TABLE: row headers]` |
| `[IMAGE]` | The next thing is a picture. `[IMAGE: answer reveal]` keeps it for review and places it nowhere |
| `[CHOICES]` | Typed letters `A.` or `A)`. A table whose first column runs A, B, C is the choices |
| `[ANSWER]` | The letter, or letters. If it cannot be read it is left empty, not guessed |
| `[EXPLANATION]` | Blocks, as in the stem |
| `[SOURCE]` | `File:` and `Page:` or `Pages: 5-6` |
| `[FLAGS]` | `type: what is wrong`, one per line |
| `[END QUESTION]` | Closes the question |

Tables and pictures are placed where the body has them, with or without `[TABLE]` and
`[IMAGE]`; those two markers are promises AXOM checks. Only the next letter in order
starts a choice, so a line beginning "E. coli" inside choice B stays text. Word's
automatic lettering is not in the text, so the template asks for typed letters.

`parseMarkedBody` reads a neutral stream (`DocxBodyElement`: paragraph, table, image,
equation, in document order), which `readDocxBody` produces.

## Reading a Word file

`docxToQuestions(bytes, defaults)` returns questions, picture files, issues and anything
it could not tie to a question. A document with markers is read by its markers. A document
without them goes through AXOM's existing text parser: each table, picture and set-off
equation is swapped for an anchor line before parsing and swapped back wherever the parser
kept that line (`fromDrafts.ts`). One mechanism serves unmarked Word files and PDFs, and
there is no second importer.

What the reader keeps, in document order:

- Paragraphs, with sub and superscripts and a marked word or two as rich text.
- Word's automatic numbering and lettering, which is in no run of text, including
  restarts and styles that number.
- Tables with their cell boundaries: column and row merges, heading rows, rich cells. A
  one-cell table is read as a box round its text.
- Pictures, with alt text, the crop the document applies, and their real pixel size and
  checksum from the bytes. Old-style (VML) pictures too.
- Equations, as LaTeX and as plain text.
- Text boxes, content controls, links, fields (without their codes), tracked changes read
  as accepted, characters typed in the Symbol and Wingdings fonts (so μg does not become mg).

What it reports and does not import: charts, SmartArt and drawn shapes; linked pictures;
EMF, WMF, TIFF and BMP pictures; hidden text; comments; a table inside a cell (read as
lines). It refuses `.doc`, OpenDocument, password-protected and damaged files with a reason.

**Formatting that could give the answer away is never imported.** Formatting on one whole
choice, and a tick beside a choice, are left out of the question and are never used as the
key. Bold, underline, highlight, colour and strike-through on one choice and not the
others are also reported as a possible answer marking (`isPossibleAnswerMark`). Italics
alone are not reported: organism names and terms are set that way for their own sake.

No library is added: the ZIP is inflated with the platform's `DecompressionStream` and the
XML is read by a small parser with no DTD and no entity expansion. `jszip` stays a dev
dependency and is the oracle in the tests.

**How it was checked.** The committed fixtures were written by real producers: the
template as AXOM builds it, the same template opened and saved by Microsoft Word, and two
documents built by pandoc. Locally, the reader was run over 39 Word-authored files from
pandoc's test suite and compared with pandoc's own reader: 99.8% of words agree, and the
one difference is a restarted list that this reader numbers as Word draws it.

## The existing PDF import as package questions

`pdfDraftsToQuestions` takes what the existing pipeline returns (drafts, figures, figure
placements, page lines, deck pages) and writes package questions. A figure goes between
the lines it sits between; when that cannot be worked out it goes after the text with a
flag. A figure the placer held back on an answer page becomes an `answer_reveal` asset
tied to its clean copy; one below an answer goes to the explanation; one with no question
is listed for placing by hand. `pdfToQuestions` runs the existing passes in the browser.
In a PDF with no structure tags, tables still arrive as text: rebuilding them from
positions is not done.

## A tagged PDF as package questions

Word and PowerPoint write a structure tree into the PDFs they export. pdf.js returns it
(`page.getStructTree()`, and `getTextContent({ includeMarkedContent: true })` for the
text of each tagged piece). `loadTaggedPdf` collects both for every page, and
`readTaggedPage` turns a page into the same body elements the Word reader produces:
paragraphs, list items with their printed labels, tables with heading rows and row names,
and figures with their boxes and alternative text. Page furniture outside the tags is
left out. No table is guessed from positions.

- **A document** is read in the order of its tags. A figure large enough to be one is in
  the text where the tags put it, so it lands between the lines it sits between. One
  printed straight after the last choice is moved to the question and flagged for a
  person to check.
- **A slide** is read by position, because text boxes are tagged in the order they were
  made. Text at the same height is one line. A graph drawn as many shapes is one region.
  Its axis numbers, axis titles and curve letters are text of the slide: they are taken
  out of the running text, the region grows to cover them, and they are kept as the
  picture's description. A line shaped like a choice or a numbered question is never
  taken. A bare number at the foot of several pages is removed as a page number.
- **Sets.** A file can hold several sets of questions, each numbered from 1. `splitParts`
  splits the text where the numbering goes back to 1 and each set is parsed on its own.
  Question ids then carry the set (`<bank>-s2-q03`), `source.set` records it and
  `source.setTitle` keeps the line printed above it. The set's heading becomes the topic
  only when the tags call that line a heading.
- **A picture that belongs to no question.** It is listed in `unplaced`. If it sits on a
  page that holds a question, that question is flagged `media_association_uncertain`,
  since the picture may be its own. A picture on a page with no question (a logo on a title
  slide) holds nothing back.
- **Answer sections.** A separate section of numbered answers goes to the one set that has
  exactly those question numbers and no answers of its own. If it fits none, or more than
  one, it is applied to none. A key in any other shape printed after the last set is cut
  out when an earlier set has no answers, because nothing says whose it is. The parser
  reads a section only under a heading it knows; when it cannot read one as printed, the
  heading is reworded to "Answers and Explanations:" and the entries are left untouched.
- **An answer key set out as a table** (question number, then letter) goes to the parser as
  key lines. It never becomes a table of a question.
- **An answer slide** is kept whole as an `answer_reveal` picture of the page. Which choice
  a drawn mark points at is not read here: that is Codex's `pdfMarkedAnswers.ts`. A
  question whose only key is a mark has no key and says why.

The current tagged-PDF import path keeps a choice marked only by a drawn vector
shape in review. Its bulk confirmation list requires a uniquely matched,
source-backed single-choice candidate that would otherwise become ready; it
cannot make an unrecognized drawing into a key. The synthetic three-question
slide deck has zero bulk candidates and all three questions remain held for
manual source review. This is a verified limit of that import path, not approval
to infer the marked choices.

`taggedPdfToQuestions` returns the questions, the issues, what has to be drawn from the
PDF for each picture (`renders`: a page, and a box for a region), what could not be tied
to a question (`unplaced`), plain notes and a counts-only report.

In the browser, `taggedPdfFileToQuestions(buffer, defaults)` does the whole trip: it
reads the file, converts it, draws each page that has a picture once on a canvas (up to
three times the page's size, longest edge 1,600 pixels) and cuts the pictures out, then
gives every asset the size, weight and checksum of its drawn picture. It returns the
conversion plus `files`, one PNG for each asset under the asset's file name, ready for
`saveReviewedImport`. For a PDF with no tags it returns `{ tagged: false }` and the
caller falls back to `pdfToQuestions`. A development-only page, `/harness/tagged-pdf.html`,
runs it on an invented PDF built in the page, and `e2e/tagged-pdf-harness.spec.ts` checks
it in a real browser.

## Ready, needs review, unresolved

`questionReadiness(question, issues)` gives one verdict: `readiness`, the `reasons` that
hold the question back, and `advisories` that do not. It follows decision 7.

| Verdict | When |
| --- | --- |
| Ready | A verified key and nothing blocking. Advisories may be present |
| Needs review | A key that is not verified, or a blocking doubt. Or no key, with the answer kept in a form a person can read (`answer_needs_review`) |
| Unresolved | An error stops it being run. Or no answer could be read and nothing was kept to settle it |

- **A verified key** has evidence `printed-key` or `reviewer`. A key read from a slide that
  marks the answer, worked out from the wording of an explanation, or given with no source
  at all is not verified.
- **Blocking** is the default. A warning holds a question back unless its code is on the
  advisory list in `readiness.ts`, so a code added later blocks until someone classifies
  it. Blocking today: `source_inconsistency`, `media_association_uncertain`,
  `table_parse_uncertain`, `needs_review` (the parser's own doubt about a boundary),
  `possible_answer_marking`, `choices_incomplete`, `unsupported_content`, and a picture
  that shows the answer placed where the question would show it.
- **Advisory:** `media_position_uncertain` (the picture is the question's; only its place
  among the lines is unsure), `source_nonkey_discrepancy`, `possible_duplicate`, `scope_mismatch`, `media_cropped`,
  `rich_text_escaped`, `tracked_changes`, `unknown_field`, `unknown_flag`,
  `asset_reference_broken` (not needed to answer). Plain information, such as a missing
  explanation, is neither.
- A package-level warning (two logos on a title slide) does not hold any question back.
- **A person sets an answer** with `withReviewedAnswer(question, label)`. The key is
  recorded with evidence `reviewer` and the request for review is cleared. Only a person's
  action calls it. A proposal from a program, such as a mark read off a slide, goes to the
  person first. Run `assessBank` again afterwards.
- **In the import review** a key read from a marked answer slide is preselected and named
  as the slide's suggestion. It counts only when the person confirms it outside the
  answering view; if they clear the choice, it stays cleared.

## Saving a package through the canonical import

There is one way to save reviewed questions: `prepareReviewedImport` and
`saveReviewedImport` in `lib/questionImportSave.ts`. A package is saved by that code and
by no second path. This is the typed contract for the import screens:

```ts
const bank = await extractPdfBank(file, manifest);            // browser: read, convert, draw, assess
if (!bank.tagged) { /* fall back to pdfToQuestions */ }
// preview: bank.pkg, bank.verdicts, bank.counts, bank.files, bank.unplaced, bank.notes
const saved = await saveBank(bank.pkg, bank.issues, bank.files, { library, store }, {
  acknowledged, sourceText: bank.sourceText, sourceBytes: bank.sourceBytes, notes: bank.notes,
});
// saved.status: "saved" | "already-saved" | "nothing-ready" | "failed"
```

- `packageToReviewedImport` builds one request **for each set of the source** (decision 8).
  Each set becomes its own saved set, titled "Bank: set 2 (its heading)", and every
  question keeps the number its source gave it. `saveBank` prepares and saves them in turn.
- With `sourceText`, the library keeps one record of the source file, found again by its
  checksum, and every set made from the file is tied to that record. Without it only the
  questions are saved.
- Only a ready question is offered. One that needs review is offered once its id is in
  `acknowledged`, and never without a key. A question needs 2 to 9 choices (A to I,
  `MAX_PACKAGE_CHOICES`); more means merged questions, and review cannot override that.
  The plain-text parsers still read choice letters A to H only. Two questions of one set that share a number are
  both held. Everything held is in `held` with its reasons.
- The sets are filed by the manifest: `scope: { module, week }`. `filing.agrees` says
  whether the curriculum puts that module in the manifest's term.
- All image bytes are saved in the existing attachment vault. Stable asset IDs join them
  to blocks. Restricted roles are enforced by the shared renderer: answer-reveal and
  explanation images appear after answering, whole source pages only in review. An image
  a block already places is not shown again from the asset list.
- Reimport repairs missing bytes without duplicating questions. A later answer review
  adds only newly accepted questions in a continuation set; prior attempts stay attached.
- Advisory notes travel with the question as its warnings.
- A second import of the same file is recognised and reuses the first. Nothing is written
  twice. The comparison includes the set's title and the questions' topic, so the same file
  filed under a different bank is a different import.
- A refusal by the canonical checks, or a write that fails, gives `status: "failed"` and
  the reason in `errors`. It is never reported as a save.

`QuestionRecord.content` holds the package question, including provenance. Legacy strings
remain searchable and editable; deliberate text edits take precedence over source blocks.
The optional field stays on schema 34. Portable restore rejects malformed content instead
of silently stripping it. Held questions are not saved as scored questions: keep the source
file and reopen it for later verification. Persisting an unfinished review remains follow-up.

### The harness page

`/harness/pdf-import.html` on the dev server runs the whole import on the app's real
store, in whatever browser profile opens it: choose a PDF (and, to file it, a bank's
`manifest.json` or the fields), read the preview, switch between how a question looks
while open, once answered and in review, set an answer by hand where the source only
marks it, import, reload, and read the check of what was saved. Its summary, result and
workspace panels hold counts only. It is not in the production build.

pdf.js is used as the app already configures it: no `wasmUrl`, `standardFontDataUrl` or
`cMapUrl`. A PDF whose pictures are JPEG 2000 or whose fonts are not embedded could draw
blank or in a stand-in font. The harness counts blank pictures; the three GOER files drew
none and raised no browser warning.

## What is private

The repository is public. Faculty questions, answer keys, explanations and pictures from
course files are never committed. `fixtures/qbank/.gitignore` enforces it and a test asks
git that it does. Committed tests run on an invented bank whose eight questions are shape
twins of the hard cases. A real bank is built and checked on the owner's machine, and the
check prints counts only.

## Phases

| Phase | Scope | State |
| --- | --- | --- |
| 1 | Model, package, checks, markers, template, fixtures, tests | Built (`c25718d`) |
| 2 | Read a `.docx` body in document order; convert to the package; adapter from the existing PDF import | Built (`96c5cd9`) |
| 3 | Import preview: counts, issues, rendered questions, media badges, moving a picture to the right place | Open. Codex wires it into `ImportPanel` and `MassImport`; `summarizePackage`, `validatePackage` and `unplaced` are its inputs |
| 4 | `content` on `QuestionRecord`; one block renderer under every exam interface; wider attachment roles; image enlarge, zoom, pan; deletion, backup and restore of the pictures | Open. Edits `questions.ts`, `questionAttachments.ts`, `ExamRunner.tsx`: Codex's files |
| 5 | Build the three Term 5 GOER Week 2 banks locally and run them as the real regression set | In part (`feat/goer-pdf-bank-import-v1`). All three PDFs are tagged and are built locally: 47 questions, 11 tables, 7 figures. 32 are ready (two banks, every key agreed by a second PDF reader) and were saved, reloaded and re-imported without a duplicate through the canonical import, in memory. 15 need review (the slide deck: its answers are drawn marks, 14 of 15 slides). In a real browser, on the harness page, each of the three files was chosen, read, previewed, classified, imported, reloaded and checked. The 32 ready questions were saved as three sets from two source files (the biostatistics file keeps its two sets), every stem, key, number, page and picture unchanged after the reload, every table cell found, no answer slide on the page while a question is open, nothing written by a second import. Not done: reading the deck's marks (Codex), the import screen (Codex) |

Highlights on an imported stem are saved as positions in the plain stem, as for typed
questions. Each paragraph (text, formatted text, callout) knows where its words start in
that stem (`components/questions/stemMarks.ts`), so a drag maps to stem positions, a
highlight is drawn in pieces across formatting, and dragging across a mark grows it, in
every exam interface. Tables, figures and equations are never marked; an edited stem
falls back to the plain text renderer.

Known limits to carry forward: a rendered question must apply an asset's `crop`. Picture bytes are stored on the
device; account sync carries the question, its blocks and the asset records, not the
bytes ([data model](../architecture/data-model.md)). Attachments are limited to PNG,
JPEG, WebP and GIF, ten per question, 8 MB each; a Word file may hold EMF or WMF
pictures, which need converting or a clear refusal.

Tests: `web/src/lib/question-content/**/*.test.ts`. Run
`npx vitest run src/lib/question-content` from `web/`. To see what the reader finds in a
folder of your own `.docx` files, counts only:
`AXOM_DOCX=/path npx vitest run src/lib/question-content/docx/inspect.local.test.ts`.
To build the real banks from their PDFs (needs poppler's `pdftocairo` for the pictures),
and then to take them through the canonical import in memory, counts only:
`AXOM_QBANK_SOURCES=/folder/with/the/pdfs npx vitest run src/lib/question-content/pdf/buildBank.local.test.ts`
and `AXOM_QBANK_PERSIST=1 npx vitest run src/lib/question-content/pdf/persistBank.local.test.ts`.
The committed proof of save, reload and no duplicates runs on the invented bank:
`toReviewedImport.persistence.test.ts`. The browser path is `e2e/pdf-import-harness.spec.ts`
on invented PDFs, and `e2e/goer-pdf-import.local.spec.ts` on the real ones (give it
`--output` outside the repository and delete that folder: a failed test writes a snapshot
of the page).

### Product verification checkpoint

`web/e2e/qbank-pdf-product.spec.ts` covers actual import, one-at-a-time preview, tables,
figures and enlargement, practice, attempt reload, duplicate import, and answer-slide gating
at 390/1440px. `qbank-real-pdf.local.spec.ts` is opt-in with `AXOM_QBANK_SOURCES` and must
write its output outside Git. Persistence regressions cover ordered content, portable
restore, missing media repair and incremental answer review. Browser checks use a separate
profile, not the learner workspace. PDF.js native structure and operator APIs remain the
parser authority; no new parser, storage system or dependency was introduced.

## Private library delivery

`web/scripts/prepare-private-library.mjs` consumes the existing local source inventory and
writes a resumable catalog, templates, validated question packages, images and original
files to a private directory. It reuses the tagged and fallback PDF, DOCX and text readers.
Identical files link to one source; known banks retain their existing canonical identities.
LFS pointers are missing source bytes, not damaged PDFs. Unsupported sources, unreadable
rows, uncertain keys and missing images remain explicit gaps or review items.

`PreparedLibrary` installs this collection through one browser-authorized folder selection
or a bounded ZIP bundle. It also accepts an offline study page, alone or with its folder,
under the [intake rules](../../web/src/lib/privateLibrary/INPUT_COMPATIBILITY.md). A configured local development server can expose the same reader
on a loopback-only, same-origin route; that route is absent from production builds.
No browser reads arbitrary Mac paths. No private content ships in Git or public assets.
Large collections use the folder reader so each file is read independently of the archive.

`lib/privateLibrary/install.ts` backs up the current workspace, validates source/template
hashes and image bytes, and uses the existing template vault and `saveBank`. Ready banks
are flushed immediately; held-only documents checkpoint in bounded batches. Templates remain discoverable without enrollment;
only verified stored questions enter quizzes. Reinstallation preserves reviewed answers,
learner progress and existing course edits. Installation failures remain visible and retryable.

Held packages use the existing document vault and question attachment store. Their image
references participate in workspace backup/restore and post-reload maintenance. Backups
with more than 128 MiB of images use a binary ZIP alongside workspace JSON, avoiding
browser string limits; restore accepts both this archive and existing JSON backups. Original
source bytes use Decode's existing local original-file store; keep the private collection
for transferring/restoring those originals. School and generated questions remain distinct;
source ingestion does not fulfill supplementary generation quotas.

Acceptance: `e2e/private-library.local.spec.ts` is opt-in with `AXOM_PRIVATE_LIBRARY_DIR` or
`AXOM_PRIVATE_BUNDLE`. It uses first-run setup and the actual file chooser, without seeded
course/question records. It checks loading, scopes, practice, images, results, reload and
repeat installation. A persistent clean Chrome profile is used for large-collection storage;
incognito's separate quota is not representative of the user's normal workspace.
`AXOM_PRIVATE_WORKSPACE_BACKUP` additionally restores an exported workspace through Settings
inside that isolated profile, then checks that installation preserves its questions, notes,
attempts and tracker records. It never writes the learner's browser profile directly.
Collections exceeding the existing account snapshot limit are identified as device-local
in the library; a portable backup and the separate private collection remain necessary.

## Questions and Slides presentation

The standard QBank player exposes Questions | Slides beside Tutor | Exam in setup
and throughout a run. Mode is fixed once the run starts; presentation can change
without replacing the question DOM, engine, question IDs, picks, strikeouts, flags,
annotations or attempts. The device remembers presentation separately from learner
data. A blocked preference write keeps the current view usable and reports that it
could not be remembered.

Slides is a reading layout for canonical question text, tables and figures, labelled
"Study slide". It does not fabricate an original slide. Existing role checks still
hide answer/explanation imagery before reveal, and hold whole source-page assets
until review. A finished block's saved review offers the same switch and draws the
original PDF page through SourcePagePreview when its source record/page is known.
Missing originals have the existing attach-original recovery; revisiting either view
never scores again. Other exam simulation skins retain their existing renderers.

## Read-only private corpus audit

From `web/`, run `node scripts/audit-private-library.mjs <collection> <inventory.json>
<new-private-report.json>`. The report destination must be outside this repository,
public assets and the source collection. It is created with private permissions and
never overwritten. This uses the original inventory, SHA-256 checks of original and
portable bytes, package readers, assessBank and media hashes. It never changes the
collection, approves keys, imports learner data or publishes content.

The audit separates reported and revalidated readiness, exact duplicates, missing/LFS
originals, package errors, literal term/module/week evidence and prepared assignments.
Quiz numbers are never weeks. Ranges and conflicting evidence remain unassigned;
week basis remains unconfirmed because the old inventory does not encode it.
Private source paths exist only in the local report. Aggregate counts are not proof
of complete T1–T5 mapping, content rights or hosted publication.

Local audit 2026-10-11: 651 source entries, 28 templates, 645 matching originals, six
missing/LFS originals, zero changed originals; 362 ready questions and 11,599 held
extraction candidates; 23 duplicate links. No audited package/image integrity errors.
560 entries require mapping review. 39 prepared week assignments differ from literal
inventory evidence, including explicit known-bank assignments that require separate
interpretation. No source or learner data was changed. The full private report stays
outside Git. Complete source-authoritative T1–T5 coverage is still unverified.
