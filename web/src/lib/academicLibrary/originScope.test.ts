import { describe, expect, it } from "vitest";
import type { PackageQuestion } from "../question-content/package";
import { originOf, originPolicyFingerprint, ORIGIN_RULES, resolveVisitorScope, type OriginEvidence } from "./originScope";

const question = (overrides: Partial<PackageQuestion> = {}): PackageQuestion => ({
  id: "q1", source: { filename: "jd lecture.pdf" },
  stem: [{ type: "text", text: "Synthetic stem?" }],
  choices: [{ id: "a", label: "A", blocks: [{ type: "text", text: "One" }] }],
  assets: [], provenance: { method: "authored", sourceChecksum: `sha256:${"a".repeat(64)}` }, ...overrides,
});
const evidence = (overrides: Partial<PackageQuestion> = {}, rest: Partial<OriginEvidence> = {}): OriginEvidence => ({
  question: question(overrides),
  bank: { source: { filename: "jd lecture.pdf", sourceWeekDeclared: true }, bank: { id: "lecture-1", title: "Lecture 1" } }, ...rest,
});
const verdict = (overrides: Partial<PackageQuestion> = {}, rest: Partial<OriginEvidence> = {}) => resolveVisitorScope(evidence(overrides, rest));

describe("who may see a question (D10)", () => {
  it("lets every ordinary origin reach visitors", () => {
    expect(verdict()).toEqual({ scope: "visitors" });
    expect(verdict({ axom: { share: "visitors", origin: "imcq" } })).toEqual({ scope: "visitors" });
    for (const origin of ["jd", "madcow", "claudefather", "natalie", "blueslides", "imcq", "esoft", "lms", "oplg", "extra"]) {
      expect(originOf(origin), origin).toBeUndefined();
    }
  });

  it("keeps an explicit signed-in or owner tag away from visitors, whatever else says", () => {
    expect(verdict({ axom: { share: "signed-in" } })).toEqual({ scope: "signed-in", reason: "share:signed-in" });
    expect(verdict({ axom: { share: "owner" } })).toEqual({ scope: "signed-in", reason: "share:owner" });
  });

  it("finds a private origin in any field that names it, and beats an explicit visitors tag", () => {
    const cases: Array<[string, Partial<PackageQuestion>, Partial<OriginEvidence>?]> = [
      ["origin:uworld", { axom: { share: "visitors" }, source: { filename: "UWorld Block 2.pdf" } }],
      ["origin:amboss", { assets: [{ id: "i", filename: "f.png", mimeType: "image/png", role: "stem", questionId: "q1", sourceFile: "AMBOSS question.pdf" }] }],
      ["origin:first-aid", { teaching: { version: 1, answerLabel: "A", whyCorrect: "", mechanism: "", highYieldRule: "", distractors: [],
        sourceReferences: [{ sourceId: "First Aid 2024", pdfPages: [1], purpose: "x" }],
        factCheck: { status: "SOURCE_CHECKED", humanReviewerApproved: true, answerChanged: false, limitations: [] } } }],
      ["origin:pathoma", { axom: { alsoIn: ["imcq", "Pathoma ch 4"] } }],
      ["origin:grays-anatomy", {}, { source: { name: "Gray's Anatomy plates.pdf" } }],
      ["origin:guyton-hall", {}, { bank: { source: { filename: "x.pdf", sourceWeekDeclared: false, institution: "Guyton and Hall" }, bank: { id: "b", title: "T" } } }],
      ["origin:commercial-review", { source: { filename: "Kaplan cardio.pdf" } }],
      ["origin:commercial-review", { source: { filename: "Boards & Beyond renal.pdf" } }],
      ["origin:sgu-clinical-skills", {}, { bank: { source: { filename: "x.pdf", sourceWeekDeclared: false }, bank: { id: "b", title: "OSCE station" } } }],
      ["origin:anking", { source: { filename: "AnKing deck.pdf" } }],
      ["origin:lippincott", { source: { filename: "Lippincott Biochem.pdf" } }],
    ];
    for (const [reason, overrides, rest] of cases) {
      expect(verdict(overrides, rest), reason).toEqual({ scope: "signed-in", reason });
    }
  });

  it("does not mistake ordinary words for a private origin", () => {
    // Plain Anki exports, "gray matter", first-year material and Banking as a word are all ordinary.
    for (const text of ["Anki export of my cards.txt", "gray matter of the cord.pdf", "Lecture 1 - Anki.pdf", "banking on glycogen", "First line aid",
      "FA 16:0 palmitate", "FAs and beta oxidation", "First-Year orientation.pdf", "Underworld", "The osculating cell", "Unboxed"]) {
      expect(originOf(text), text).toBeUndefined();
    }
    for (const text of ["First Aid", "first-aid.pdf", "FA 2023.pdf", "U World", "uwsa2", "standardized patients", "standardised patient encounter", "gray’s anatomy"]) {
      expect(originOf(text), text).toBeDefined();
    }
  });

  it.each([
    ["UWorld_Block_1.pdf", "uworld"], ["Lecture_Pathoma_4.pdf", "pathoma"],
    ["First_Aid_2024.pdf", "first-aid"], ["SGU_Clinical_Skills_1.pdf", "sgu-clinical-skills"],
  ])("recognizes private origins separated by underscores in %s", (filename, origin) => {
    expect(verdict({ source: { filename } })).toEqual({ scope: "signed-in", reason: `origin:${origin}` });
  });

  it("keeps a private figure without optional sourceFile metadata away from visitors", () => {
    expect(verdict({ assets: [{ id: "i", filename: "UWorld.png", mimeType: "image/png", role: "stem", questionId: "q1" }] }))
      .toEqual({ scope: "signed-in", reason: "origin:uworld" });
    expect(verdict({ assets: [{ id: "i", filename: "assets/AMBOSS_figure.png", mimeType: "image/png", role: "stem", questionId: "q1" }] }))
      .toEqual({ scope: "signed-in", reason: "origin:amboss" });
  });

  it("recognizes a private origin however its name is glued together", () => {
    const names: Record<string, string[]> = {
      "first-aid": ["FirstAid2024.pdf", "FirstAidStep1.pdf", "firstaid2024.pdf", "First.Aid.2024.pdf", "First%20Aid.pdf", "1st aid notes", "FA2024step1", "First\u200bAid 2024"],
      pathoma: ["Pathoma2023", "PathomaCh4", "myPathoma"],
      "grays-anatomy": ["GrayAnatomy", "Grays_Anatomy2", "graysanatomy", "Grays for Students.pdf"],
      lippincott: ["LippincottBiochem"], "guyton-hall": ["GuytonHall13"], amboss: ["AMBOSS2", "ambossqbank", "AMBOSSQbank"],
      uworld: ["UWorldBlock2.pdf", "uworld2024", "uworldblock2", "MyUWorld.pdf", "U.World", "UWorld.57.36.pdf", "UWBlock3", "UW block", "\uFF35World"],
      anking: ["AnKingMed", "AnKingV12", "ankihub2"],
      "commercial-review": ["NBME30.pdf", "SketchyMicro.pdf", "sketchypharm", "Kaplan2020", "BoardsAndBeyond2", "BnB renal", "B&B cardio", "USMLE-Rx", "USMLERx",
        "TrueLearn", "Rx Bricks", "BRS Physiology", "Goljan2", "NetterPlates", "COMBANK"],
      "sgu-clinical-skills": ["OSCE1", "OSCEs2024", "Fall_OSCEs_set", "OSCEPrep", "ClinicalSkills2", "Clinical Skill session"],
    };
    for (const [origin, list] of Object.entries(names)) for (const name of list) expect(originOf(name)?.id, name).toBe(origin);
    // Ordinary names stay ordinary when they are split apart.
    for (const name of ["KaplanMeierCurves.pdf", "Kaplan-Meier curves.pdf", "GrayMatter2", "BankingOnGlycogen", "SyrianKings", "UrbanKing", "UnderworldMyth", "Week2Lecture10",
      "T5GOERBlock1", "FTM1 Lecture 12", "FirstYear2024", "FAOxidation", "RxCalculations", "BBloodTypes", "iMCQ Session 4", "BlueSlidesSet2", "OsciloscopeLab"]) {
      expect(originOf(name), name).toBeUndefined();
    }
  });

  it("reads every field that can say where a question came from", () => {
    const signedIn = (reason: string) => ({ scope: "signed-in", reason });
    expect(verdict({ bankId: "uworld-block-2" })).toEqual(signedIn("origin:uworld"));
    expect(verdict({ course: "AMBOSS" })).toEqual(signedIn("origin:amboss"));
    expect(verdict({ discipline: "Clinical Skills" })).toEqual(signedIn("origin:sgu-clinical-skills"));
    expect(verdict({ provenance: { method: "manual-transcription", notes: "Typed from a UWorld screenshot" } })).toEqual(signedIn("origin:uworld"));
    expect(verdict({ provenance: { method: "pdf-import", tool: "anking-export 2" } })).toEqual(signedIn("origin:anking"));
    expect(verdict({}, { source: { module: "Clinical Skills" } })).toEqual(signedIn("origin:sgu-clinical-skills"));
    const bank = { source: { filename: "x.pdf", sourceWeekDeclared: false }, bank: { id: "b", title: "T" } };
    expect(verdict({}, { bank: { ...bank, course: { name: "Pathoma" } } })).toEqual(signedIn("origin:pathoma"));
    expect(verdict({}, { bank: { ...bank, bank: { ...bank.bank, discipline: "OSCE" } } })).toEqual(signedIn("origin:sgu-clinical-skills"));
    expect(verdict({}, { bank: { ...bank, course: { name: "GOER" } } })).toEqual({ scope: "visitors" });
  });

  it("keeps a question whose explanation or teaching cites a private book, but not ordinary prose", () => {
    const explains = (text: string) => verdict({ explanation: [{ type: "text", text }] });
    expect(explains("As First Aid lists, the rate-limiting step is ...")).toEqual({ scope: "signed-in", reason: "mention:first-aid" });
    expect(explains("See FA 2024, page 130.")).toEqual({ scope: "signed-in", reason: "mention:first-aid" });
    expect(explains("UWorld explains this well.")).toEqual({ scope: "signed-in", reason: "mention:uworld" });
    expect(explains("See _UWorld_ for this explanation.")).toEqual({ scope: "signed-in", reason: "mention:uworld" });
    const teaching = (why: string) => verdict({ teaching: { version: 1, answerLabel: "A", whyCorrect: why, mechanism: "", highYieldRule: "", distractors: [],
      sourceReferences: [], factCheck: { status: "UNVERIFIED", humanReviewerApproved: false, answerChanged: false, limitations: [] } } });
    expect(teaching("Pathoma chapter 6 states ...")).toEqual({ scope: "signed-in", reason: "mention:pathoma" });
    // Ordinary words and other books' method names stay with visitors.
    for (const text of ["Plot survival with a Kaplan–Meier curve.", "Kaplan-Meier estimates censor at the last visit.", "first aid for a burn is cool water",
      "The gray matter holds neuronal cell bodies.", "A sketchy history is documented.", "Banking on transport."]) {
      expect(explains(text), text).toEqual({ scope: "visitors" });
    }
    // A stem is not scanned: it is not a citation, and the rule is about where the material came from.
    expect(verdict({ stem: [{ type: "text", text: "A patient asks about First Aid for a burn." }] })).toEqual({ scope: "visitors" });
  });

  it("has one line per origin, all signed-in, and fingerprints the rules", async () => {
    expect(new Set(ORIGIN_RULES.map((rule) => rule.id)).size).toBe(ORIGIN_RULES.length);
    expect(ORIGIN_RULES.map((rule) => rule.id)).toEqual(["first-aid", "pathoma", "grays-anatomy", "lippincott", "guyton-hall",
      "amboss", "uworld", "anking", "commercial-review", "sgu-clinical-skills"]);
    const fingerprint = await originPolicyFingerprint();
    expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
    expect(await originPolicyFingerprint()).toBe(fingerprint);
  });
});
