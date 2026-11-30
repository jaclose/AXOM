// ===========================================================================
// Who may see a question, by where it came from (owner decision D10).
//
// Every origin is for visitors unless a line here says otherwise: material from
// commercial review books, question banks and diagram sets, and clinical-skills
// material, stays with signed-in learners. Changing an origin is a one-line edit.
//
// Pure data and pure functions. Postgres never sees an origin, so this table is
// applied when the visitor copy is built and again by its release audit.
// ===========================================================================
import { sha256 } from "../question-content/assets";
import { blocksToPlainText } from "../question-content/blocks";
import type { PackageAxomExtension, PackageQuestion, PackageSource } from "../question-content/package";

/** "signed-in" means "not visitors": signed-in learners of an approved course still read it. */
export type OriginScope = "visitors" | "signed-in";

export interface OriginRule {
  id: string;
  scope: OriginScope;
  /** How the origin shows up in file names, titles and tags. Matched without case. */
  aliases: readonly RegExp[];
  /** Unambiguous product names that, in an explanation or teaching text, cite the origin. */
  mentions?: readonly RegExp[];
}

export const ORIGIN_RULES: readonly OriginRule[] = [
  { id: "first-aid", scope: "signed-in", aliases: [/\b(?:first|1st)[\s_-]*aid/i, /\bFA[\s_-]?20[12]\d\b/i],
    mentions: [/\bFirst Aid\b/, /\bFA[\s_-]?20[12]\d\b/] },
  { id: "pathoma", scope: "signed-in", aliases: [/\bpathoma/i], mentions: [/\bPathoma\b/] },
  { id: "grays-anatomy", scope: "signed-in", aliases: [/\bgray['’]?s?[\s_-]*anatomy/i, /\bgray['’]?s[\s_-]+for[\s_-]+students/i] },
  { id: "lippincott", scope: "signed-in", aliases: [/\blippincott/i], mentions: [/\bLippincott\b/] },
  { id: "guyton-hall", scope: "signed-in", aliases: [/\bguyton/i] },
  { id: "amboss", scope: "signed-in", aliases: [/\bamboss/i], mentions: [/\bAMBOSS\b/i] },
  { id: "uworld", scope: "signed-in", aliases: [/\bu[\s_-]?world/i, /\buwsa\d*\b/i, /\bUW\b/], mentions: [/\bU[\s_-]?World\b/i, /\bUWSA\d*\b/i] },
  { id: "anking", scope: "signed-in", aliases: [/\ban[\s_-]?king/i, /\bankihub/i], mentions: [/\bAnKing/i] },
  // Other commercial review books, question banks and diagram sets. Textbooks are not listed.
  { id: "commercial-review", scope: "signed-in", aliases: [/\bkaplan(?![\s_–—-]*meier)/i, /\bboards?[\s_-]*(?:and|&|n)[\s_-]*beyond/i, /\bB(?:n|&)B\b/i,
    /\bsketchy/i, /\bosmosis\b/i, /\bnbme/i, /\busmle[\s_-]*rx\b/i, /\bscholar[\s_-]*rx\b/i, /\brx[\s_-]*bricks?\b/i, /\btrue[\s_-]*learn\b/i,
    /\bcom(?:bank|quest)\b/i, /\bBRS\b/, /\bboard[\s_-]*review[\s_-]*series\b/i, /\bgoljan/i, /\bnetter/i, /\bpicmonic/i, /\bpixorize/i, /\bphyseo/i,
    /\bonline[\s_-]*med[\s_-]*ed\b/i, /\blecturio/i, /\bkenhub/i, /\bmehlman/i, /\bmksap/i],
    mentions: [/\bBoards (?:and|&) Beyond\b/i, /\bSketchy\b/, /\bKaplan\b(?![\s–—-]*Meier)/, /\bNBME\b/, /\bUSMLE[\s-]?Rx\b/i, /\bTrueLearn\b/i] },
  { id: "sgu-clinical-skills", scope: "signed-in", aliases: [/\bosces?\d*\b/i, /\bclinical[\s_-]*skills?\b/i, /\bstandardi[sz]ed[\s_-]*patients?\b/i] },
];

/** Change this when the projection itself changes, so an older copy is audited as older. */
export const VISITOR_PROJECTION_VERSION = 3;

/** Identifies the exact rules a visitor copy was made under. */
export async function originPolicyFingerprint(): Promise<string> {
  const canonical = JSON.stringify({
    version: VISITOR_PROJECTION_VERSION,
    rules: ORIGIN_RULES.map((rule) => [rule.id, rule.scope, [rule.aliases, rule.mentions ?? []]
      .map((patterns) => patterns.map((pattern) => `${pattern.source}/${pattern.flags}`))]),
  });
  return (await sha256(new TextEncoder().encode(canonical))).slice(7);
}

/**
 * The ways a name may be read. File names glue words together ("UWorld_Block1", "FirstAid2024",
 * "NBME30"), and a regex word boundary sees such a name as one word, so each rule is also tried
 * on the name with its separators as spaces and with its words split apart.
 */
function readings(text: string): string[] {
  const plain = text.normalize("NFKC").replace(/\p{Cf}/gu, "");
  const words = plain.replace(/%20|[_.+]+/g, " ");
  const split = words.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2").replace(/(\p{Lu}+)(\p{Lu}\p{Ll})/gu, "$1 $2")
    .replace(/(\p{L})(\d)/gu, "$1 $2").replace(/(\d)(\p{L})/gu, "$1 $2");
  return [plain, words, split];
}
const matches = (patterns: readonly RegExp[], texts: readonly string[]) => patterns.some((pattern) => texts.some((text) => pattern.test(text)));

/** The origin a text names, if a rule knows it. */
export function originOf(text: string): OriginRule | undefined {
  const texts = readings(text);
  return ORIGIN_RULES.find((rule) => matches(rule.aliases, texts));
}

/** The private origin an explanation or teaching text cites by name, if any. */
export function mentionOf(text: string): OriginRule | undefined {
  const texts = readings(text);
  return ORIGIN_RULES.find((rule) => rule.scope !== "visitors" && matches(rule.mentions ?? [], texts));
}

/** Names the origin evidence of one question that decides what visitors may see. */
export interface OriginEvidence {
  question: PackageQuestion;
  bank: { source: PackageSource; bank: { id: string; title: string; topic?: string; discipline?: string }; course?: { name: string } };
  source?: { name?: string; module?: string };
}

/** Every field that can name where a question, its teaching or its figures came from. */
export function originEvidence({ question, bank, source }: OriginEvidence): string[] {
  const teaching = question.teaching;
  return [
    question.source.filename, question.source.setTitle,
    ...question.assets.flatMap((asset) => [asset.filename, asset.sourceFile]),
    ...(teaching?.sourceReferences ?? []).map((reference) => reference.sourceId),
    teaching?.factCheck.answerKeyEvidence?.sourceId,
    ...(teaching?.factCheck.supportingExcerpts ?? []).map((excerpt) => excerpt.sourceId),
    question.axom?.origin, ...(question.axom?.alsoIn ?? []),
    question.bankId, question.course, question.discipline, question.provenance.tool, question.provenance.notes,
    bank.source.filename, bank.source.institution, bank.source.declaredTitle,
    bank.bank.id, bank.bank.title, bank.bank.topic, bank.bank.discipline, bank.course?.name, source?.name, source?.module,
  ].filter((text): text is string => typeof text === "string" && text.length > 0);
}

/** The explanation and teaching prose of a question, as it would be read. */
export function teachingProse(question: PackageQuestion): string[] {
  const teaching = question.teaching;
  return [
    question.explanation ? blocksToPlainText(question.explanation) : "",
    teaching?.concept, teaching?.whyCorrect, teaching?.mechanism, teaching?.highYieldRule,
    ...(teaching?.distractors ?? []).flatMap((distractor) => [distractor.option, distractor.explanation, distractor.wouldFitIf]),
  ].filter((text): text is string => typeof text === "string" && text.length > 0);
}

export type VisitorScopeVerdict = { scope: "visitors" } | { scope: "signed-in"; reason: string };

/**
 * Visitors see a question only when every signal allows it. An explicit "signed-in" or
 * "owner" tag, or any origin name of a private origin anywhere in its evidence, keeps it
 * with signed-in learners: a private match beats an explicit "visitors" tag.
 */
export function resolveVisitorScope(evidence: OriginEvidence): VisitorScopeVerdict {
  const share: PackageAxomExtension["share"] = evidence.question.axom?.share;
  if (share !== undefined && share !== "visitors") return { scope: "signed-in", reason: `share:${share}` };
  for (const text of originEvidence(evidence)) {
    const rule = originOf(text);
    if (rule && rule.scope !== "visitors") return { scope: "signed-in", reason: `origin:${rule.id}` };
  }
  for (const text of teachingProse(evidence.question)) {
    const rule = mentionOf(text);
    if (rule) return { scope: "signed-in", reason: `mention:${rule.id}` };
  }
  return { scope: "visitors" };
}
