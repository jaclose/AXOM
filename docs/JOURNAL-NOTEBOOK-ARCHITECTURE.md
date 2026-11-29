# Journal Notebook Architecture

Wave 5.5D established the **Journal Foundation**. The current Ideas working
branch adds a local, reviewable cinematic desk and focused writing surface.
This is a branch implementation, not hosted release or final visual acceptance.

## Product boundary

Foundation owns the dependable writing experience:

- a notebook library and customizable hardback cover;
- today and prior-day pages;
- structured closeout fields plus unrestricted free writing;
- a user-editable local Day at a Glance;
- bounded local-first image attachments;
- previous/next page navigation and lightweight CSS page transitions;
- local export, autosave, keyboard navigation, and reduced motion.

Cinematic is an additive review surface around that foundation:

- a customizable desk scene with weather and window light, a notebook pickup,
  a real-time laptop timer, and verified recent study progress;
- a full-page writing view with optional one-at-a-time prompts and a separately
  opened day summary;
- manual return to the desk, or a gentle return after about four seconds only
  if the newly opened page has not been interacted with;
- a completion transition that returns the closed page to the desk.

The full-page camera remains over the walnut tabletop. Writing takes the
left portion of a 1320 px frame; a narrow desk margin on the right holds a
small live laptop and engraved ambience controls. When Support is open, that
margin becomes a contained support card beside the writing page, with its
links and Keep writing/Leave journal actions intact. On narrow screens the
same card becomes a dismissible side drawer so the writing page keeps its
usable width. The day summary remains separately opened.

Put down on desk changes the visible mode immediately, preserves the draft,
and returns keyboard focus to the desk page or its editor. A 760 ms transform
then settles the inline book onto the desk; pointer and writing activity
cannot cancel that committed return. Reduced motion switches modes without
the landing transform. The automatic untouched-page return uses the same
path. It pauses while Support is open or the writer is interacting. Returning
from the camera view does not leave the editor or bypass any later durable
write gate on page navigation or closing the journal.

The journal uses ordinary semantic HTML and CSS transforms, without a WebGL,
canvas, or physics dependency. The desk is a shell around the same form and
persistence layer. Soundscapes use their existing separate audio lifecycle;
journal writing does not start audio or haptics by itself.

The walnut desk plate at `web/public/assets/journal/walnut-desk.webp` is an
original 1672 × 941 generated image, compressed to WebP. Its production prompt
specified a top-down matte dark walnut tabletop, subtle natural grain, warm
upper-left window light and a long diagonal shadow, a clear right half, and no
objects, text, or logos. The laptop's Apple silhouette is sourced from the
[Simple Icons Apple entry](https://simpleicons.org/?q=apple); it is used only
on the depicted computer.

The four keepsake preview images in `web/public/assets/journal/previews/` are
original hand-authored SVG illustrations of the actual cover, paper, laptop,
and lamp variants. They are embedded only in the personalization cards; the
adjacent live desk preview renders the user's staged selection. No third-party
product photography is used. AirPods use a CSS silhouette; the red over-ear
headphones use an original hand-authored SVG at
`web/public/assets/journal/over-ear-headphones.svg`. The miniature MacBook
reuses the same Apple mark as the full desk. No Beats logo is embedded.

## Desk personalization and ambience

The scene has five authored lighting presets: first light, late sun, cloud
cover, rain, and night. They describe desk ambience, not live local weather.
Automatic mode changes the displayed scene on an idle interval without writing
to the profile on each change. It pauses while the document is hidden, while
the user is writing or in full-page focus, or when reduced motion is requested.
The desk also has manual next-scene and pause/resume controls. The saved
preference records only the starting scene and whether automatic cycling is
enabled.
The weather name and controls sit on the scene as an engraved desk detail,
without a floating weather pill. The miniature desk margin repeats the
current ambience state and controls while the full page is open.

Clicking empty desk around the open book puts it down. An explicit Put book
down control does the same; editor and other interactive controls do not
trigger it. If the desk page receives no writing or other interaction, it folds
away after 4.4 seconds; closing takes 900 ms, with an immediate reduced-motion
version. A dirty page passes through the same confirmed local write gate as
other journal exits, so a failed write leaves the page open.

The Personalize menu stages a scene before saving it, and previews each
keepsake before unlock. AXOM Credits are the visible name for the existing
earned currency. The balance selector includes completed study sessions and
credited productivity days, subtracting saved keepsake ownership. A staged
purchase is discarded on Cancel and charged only after Save; historical
unlocks stay owned. New notebooks start with AirPods, while previously saved
wired headphones remain selected.

## Data model and persistence

The workspace remains schema v34 and IndexedDB-first. No database version or
object store changes are required.

Existing `JournalEntry` fields remain canonical for standup, reminder, report,
and readiness behavior. Foundation adds optional fields only:

- `freeWriting`
- `wins` and `losses`
- `attachments`
- `dayAtAGlance`
- `notebookStatus`
- `updatedAt`

Notebook title, subtitle, cover tone, and paper tone live in the optional
`profile.journalNotebook` preference. Profile normalization accepts only known
cover and paper tokens. Legacy workspaces hydrate with the visual defaults and
do not require migration.

Portable backup includes the optional entry fields and notebook preference.
Non-destructive merge continues to merge journal pages by entry ID, and keeps
the current device's profile preferences. Unknown future fields remain governed
by the existing backup compatibility policy.

## Autosave and page turns

The writing page keeps an in-memory draft for responsive typing and writes it to
the existing Zustand/IndexedDB workspace after a short idle interval. It also
gates every app-owned page turn, requested-day change, Library exit, and editor
close on the same vault flush and exact-write assertion. Every save and every
transition waits at most 5 seconds (`JOURNAL_SAVE_WAIT_MS`, the shared interface
ceiling of decision 004). A save still running after that shows "Not saved yet ·
Retry" and changes to "Saved" when the write lands. If the durability check fails
or does not answer in time, the transition is canceled, the current in-memory
draft remains open with its unload warning, and the page offers export and Save
retry actions. Leaving the Journal for another screen or for Run setup again is
the exception: it waits the same 5 seconds and goes ahead once the latest page is
in the open workspace, even when this device did not confirm the write. The app-wide save
notice then reports the failure and offers a backup that includes the page. A
browser refusing all storage used to hold the learner on the Journal, so no
other screen would open. A page that never reached the workspace (another
account signed in, a failed image) still stays. New entries are not
created until there is meaningful text, an attachment, or an included summary.
A stable generated entry ID prevents duplicate pages during closely spaced
saves.

Page transitions animate the paper container, not the form state. Navigation
flushes first, then mounts the destination day. Returning to a page reads the
persisted entry, so animation cannot become a source of text loss. Reduced
motion removes the open and page-turn animations entirely.

Browser or tab teardown cannot truthfully await asynchronous IndexedDB work, so
the Journal does not treat `beforeunload` as a durable-save guarantee. Its idle
autosave and explicit in-app transition gates are the durability boundary.

## Day at a Glance

`selectDayAtAGlance` remains the canonical read-only selector. The Journal maps
that selector into concise sections; it does not create a second scoring engine.
The user may:

- hide a section from the page snapshot;
- enter a correction for the displayed snapshot;
- include the resulting plain-text summary in the journal;
- ignore the summary and write freely.

Corrections affect only the journal snapshot. They do not mutate source logs,
tasks, habits, questions, readiness factors, or daily targets. The interface
states: “AXOM assembled this from today’s local records. Edit or ignore
anything.” No AI or clinical interpretation is claimed.

## Local image attachments

Foundation accepts JPEG, PNG, WebP, and GIF images. SVG and arbitrary files are
rejected. Limits are 3 MB per image and 12 MB per journal page. Data URLs are
stored with the journal entry in the existing IndexedDB-backed workspace.

There is no separate attachment uploader or remote URL lookup. Images save to
IndexedDB first and remain in the journal entry's workspace data. Portable
exports include that workspace data. If the user explicitly links account
protection, the normal owner-private workspace snapshot may also contain the
inline data URL when the complete snapshot fits the account byte limit. Account
status, not the presence of a local image, is the authority for whether that
copy is protected remotely. The Journal does not estimate from attachment
sizes: it mirrors the account engine's exact prepared-snapshot refusal and
links to Account and Emergency recovery. A 12 MB local page can therefore
remain readable and exportable while its current workspace is clearly marked
not protected in the account.

Users can remove an image from the page or export its original local bytes.
Whole-page Markdown export lists attachment names and sizes but intentionally
does not embed the base64 payload. The 12 MB page ceiling is a local hydration
and compatibility limit, not a promise that every locally valid page fits the
smaller account snapshot ceiling. Existing over-limit pages must remain
loadable and exportable rather than being truncated during hydration.

The page says `Saved to this workspace` only after the IndexedDB-first vault
confirms the write or its durable local fallback. A failed write keeps the open
in-memory draft and shows an explicit export-and-retry warning.

These limits protect storage; they are not an image-management system. A future
spatial placement layer should reference the same attachment IDs and must not
duplicate image bytes.

## Accessibility and motion

- Library covers are real buttons with descriptive accessible names.
- Writing controls remain labeled native inputs, textareas, and selects.
- Previous/next are explicit buttons; Arrow Left/Right also work when focus is
  on the notebook rather than inside an editable control.
- A turned page moves focus to the new page heading without forcing scroll.
- Autosave status is announced politely.
- Day-summary corrections and hide/show controls have specific names.
- Color is not the sole evidence signal.
- `prefers-reduced-motion: reduce` removes transforms and transitions.
- Mobile collapses to a single readable page column with 44 px controls and no
  horizontal scrolling.

## Future extension seams

The current notebook model leaves room for multiple notebooks, bookmarks,
search, monthly reflections, pen/ink themes, richer cover materials, and spatial
attachment metadata. Those additions should remain optional and additive. The
cinematic layer must honor these invariants:

1. Writing and navigation work without animation.
2. Text is persisted before any cinematic transition.
3. Attachments save locally first; owner-private account copying remains
   explicit, capacity-bounded, and accurately reported in Account status.
4. No audio or haptic effect is enabled by default.
5. The semantic notebook remains usable if advanced rendering fails.
