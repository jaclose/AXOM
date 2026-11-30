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
  { id: "first-aid", scope: "signed-in", aliases: [/\bfirst[\s_-]*aid\b/i, /\bFA[\s_-]?20[12]\d\b/i],
    mentions: [/\bFirst Aid\b/, /\bFA[\s_-]?20[12]\d\b/] },
  { id: "pathoma", scope: "signed-in", aliases: [/\bpathoma\b/i], mentions: [/\bPathoma\b/] },
  { id: "grays-anatomy", scope: "signed-in", aliases: [/\bgray['’]?s?[\s_-]+anatomy\b/i] },
  { id: "lippincott", scope: "signed-in", aliases: [/\blippincott\b/i], mentions: [/\bLippincott\b/] },
  { id: "guyton-hall", scope: "signed-in", aliases: [/\bguyton\b/i] },
  { id: "amboss", scope: "signed-in", aliases: [/\bamboss\b/i], mentions: [/\bAMBOSS\b/i] },
  { id: "uworld", scope: "signed-in", aliases: [/\bu[\s_-]?world\b/i, /\buwsa\d*\b/i], mentions: [/\bU[\s_-]?World\b/i, /\bUWSA\d*\b/i] },
  { id: "anking", scope: "signed-in", aliases: [/\banking\b/i, /\bankihub\b/i], mentions: [/\bAnKing\b/i] },
  // Other commercial review books, question banks and diagram sets.
  { id: "commercial-review", scope: "signed-in", aliases: [/\bkaplan\b/i, /\bboards?[\s_-]*(?:and|&|n)[\s_-]*beyond\b/i, /\bsketchy\b/i, /\bosmosis\b/i, /\bnbme\b/i],
    mentions: [/\bBoards (?:and|&) Beyond\b/i, /\bSketchy\b/, /\bKaplan\b(?![\s–—-]*Meier)/, /\bNBME\b/] },
  { id: "sgu-clinical-skills", scope: "signed-in", aliases: [/\bosces?\b/i, /\bclinical[\s_-]*skills\b/i, /\bstandardi[sz]ed[\s_-]*patients?\b/i] },
];

/** Change this when the projection itself changes, so an older copy is audited as older. */
export const VISITOR_PROJECTION_VERSION = 2;

/** Identifies the exact rules a visitor copy was made under. */
export async function originPolicyFingerprint(): Promise<string> {
  const canonical = JSON.stringify({
    version: VISITOR_PROJECTION_VERSION,
    rules: ORIGIN_RULES.map((rule) => [rule.id, rule.scope, [rule.aliases, rule.mentions ?? []]
      .map((patterns) => patterns.map((pattern) => `${pattern.source}/${pattern.flags}`))]),
  });
  return (await sha256(new TextEncoder().encode(canonical))).slice(7);
}

/** The origin a text names, if a rule knows it. */
export function originOf(text: string): OriginRule | undefined {
  // File and origin labels commonly use underscores between words. Regex word
  // boundaries otherwise treat the entire label as one word and miss its origin.
  const words = text.replace(/_/g, " ");
  return ORIGIN_RULES.find((rule) => rule.aliases.some((alias) => alias.test(words)));
}

/** The private origin an explanation or teaching text cites by name, if any. */
export function mentionOf(text: string): OriginRule | undefined {
  const words = text.replace(/_/g, " ");
  return ORIGIN_RULES.find((rule) => rule.scope !== "visitors" && (rule.mentions ?? []).some((mention) => mention.test(words)));
}

/** Names the origin evidence of one question that decides what visitors may see. */
export interface OriginEvidence {
  question: PackageQuestion;
  bank: { source: PackageSource; bank: { id: string; title: string; topic?: string } };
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
    bank.source.filename, bank.source.institution, bank.source.declaredTitle,
    bank.bank.id, bank.bank.title, bank.bank.topic, source?.name,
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
