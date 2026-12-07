import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { supabasePlatform } from "../sync/supabasePlatform.testing";

// Migrations 20261129120000 and 20261129120100 (decision 004, D1): a visitor can
// practice exactly the visitor copy of the revision that is offered right now,
// and nothing else. Replays the full migration chain, as production applies it.

const OWNER = "11111111-1111-4111-8111-111111111111"; // the owner is also a reviewer
const REVIEWER = "22222222-2222-4222-8222-222222222222";
const LEARNER = "33333333-3333-4333-8333-333333333333";
const CONTRIBUTOR = "44444444-4444-4444-8444-444444444444";
const PNG_SIZE = 64;
const MIGRATIONS = new URL("../../../../supabase/migrations/", import.meta.url);
const RELEASE_MIGRATIONS = [
  "20261113220000_academic_public_catalog.sql",
  "20261129120000_academic_visitor_projection.sql",
  "20261129120100_academic_visitor_storage_read.sql",
];
const hash = (text: string) => createHash("sha256").update(text).digest("hex");

let db: PGlite;
async function applyAll(target: PGlite, until?: string, deferred: readonly string[] = []) {
  for (const file of readdirSync(MIGRATIONS).filter((name) => name.endsWith(".sql")).sort()) {
    if (until && file >= until) break;
    if (deferred.includes(file)) continue;
    await target.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  }
}
beforeAll(async () => {
  db = await supabasePlatform();
  // Production already has the Nov 22 tracker review migration but none of
  // these three. Exercise that upgrade order, including the older-dated catalog.
  await applyAll(db, undefined, RELEASE_MIGRATIONS);
  for (const file of RELEASE_MIGRATIONS) await db.exec(readFileSync(new URL(file, MIGRATIONS), "utf8"));
  for (const id of [OWNER, REVIEWER, LEARNER, CONTRIBUTOR]) {
    await db.query("insert into auth.users(id,email) values($1,$2)", [id, `${id}@test.invalid`]);
  }
  await db.query("insert into public.academic_reviewers values($1),($2)", [OWNER, REVIEWER]);
  // A feature that opened the Storage bucket broadly must still not open the academic bytes.
  await db.exec(`create policy fixture_broad_access on storage.objects for all to anon, authenticated using (true) with check (true);`);
}, 60_000);
afterAll(async () => db?.close());

async function as<T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub',$1,true)", [user]);
    await tx.exec("set local role authenticated");
    return (await tx.query<T>(sql, params)).rows;
  });
}
/** A browser with no account. */
async function visitor<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  return db.transaction(async (tx) => {
    await tx.query("select set_config('request.jwt.claim.sub','',true)");
    await tx.exec("set local role anon");
    return (await tx.query<T>(sql, params)).rows;
  });
}
const scalar = async <T>(sql: string, params: unknown[] = []) => Object.values((await db.query<Record<string, T>>(sql, params)).rows[0])[0] as T;
const refused = (code: string) => expect.objectContaining({ code });

interface FileRow { path: string; sha256: string; byte_size: number; mime_type: string }
interface ListedRow extends FileRow { object_path: string }
const FIGURE = { sha256: hash("figure-one"), byte_size: PNG_SIZE, mime_type: "image/png" };
const ORIGINAL = { sha256: hash("original document"), byte_size: 500, mime_type: "application/pdf" };
const json = (path: string, text: string): FileRow => ({ path, sha256: hash(text), byte_size: Math.max(text.length, 1), mime_type: "application/json" });

/** The account package: what a learner downloads, and what must never reach a visitor whole. */
const accountFiles = (): FileRow[] => [
  json("catalog.json", JSON.stringify({ sources: [{ name: "private-origin.pdf" }] })),
  json("banks/b1.json", JSON.stringify({ sourceText: "FULL EXTRACTED SOURCE", held: ["held question"] })),
  { path: "banks/assets/figure.png", ...FIGURE },
  { path: "originals/source.pdf", ...ORIGINAL },
];
const visitorFiles = (): FileRow[] => [
  json("visitor/catalog.json", JSON.stringify({ sources: [{ name: "Jd lecture.pdf" }] })),
  json("visitor/banks/b1.json", JSON.stringify({ ready: ["question"], projection: 1 })),
  { path: "visitor/banks/assets/figure.png", ...FIGURE },
];

interface SeedOptions { collection?: string; ready?: number; files?: FileRow[]; plan?: string; share?: boolean; owner?: string; finish?: boolean }
interface Seeded { collection: string; revision: string; files: FileRow[]; contentHash: string }

async function seed(options: SeedOptions = {}): Promise<Seeded> {
  const collection = options.collection ?? randomUUID();
  const files = options.files ?? [...accountFiles(), ...visitorFiles()];
  const contentHash = hash(randomUUID());
  const owner = options.owner ?? OWNER;
  const [created] = await as<{ value: { collection_id: string; revision_id: string } }>(owner,
    "select public.academic_create_revision($1,$2,$3,$4,$5,$6) value", [
      JSON.stringify({ title: "Synthetic bank", module: "SAMPLE", term: "Term 1", ready_questions: options.ready ?? 7, review_questions: 2 }),
      options.plan ?? "T1 - SAMPLE - Course plan:\nWeek 1:\nLecture 1 Example [Lecture]",
      JSON.stringify({ sourceChecksums: [hash(randomUUID())] }), JSON.stringify(files), contentHash, collection,
    ]);
  await upload(created.value.revision_id, collection, files, owner);
  if (options.finish !== false) await as(owner, "select public.academic_finish_revision($1)", [created.value.revision_id]);
  if (options.share !== false) await as(owner, "select public.academic_set_visibility($1,'shared')", [collection]);
  return { collection, revision: created.value.revision_id, files, contentHash };
}
async function upload(revision: string, collection: string, files: FileRow[], owner = OWNER) {
  const seen = new Set<string>();
  for (const file of files) {
    const name = `${collection}/${file.sha256}`;
    if (seen.has(name)) continue;
    seen.add(name);
    await as(owner, "insert into storage.objects(bucket_id,name,metadata) values('academic-content',$1,$2) on conflict do nothing",
      [name, JSON.stringify({ size: file.byte_size })]);
  }
  expect(revision).toBeTruthy();
}
/** The canonical visitor manifest hash, computed independently of the database. */
function manifestHash(course: Seeded, rows: FileRow[] = course.files.filter((file) => file.path.startsWith("visitor/"))) {
  return hash(rows
    .slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    .map((file) => `${file.path}\n${file.sha256}\n${file.byte_size}\n${file.mime_type}\n${course.collection}/${file.sha256}\n`).join(""));
}
interface ReleaseArgs { user?: string; revision?: string; contentHash?: string; observedReady?: number; observedExplained?: number; rationale?: boolean; manifest?: string; visitorQuestions?: number }
const release = (course: Seeded, overrides: ReleaseArgs = {}) => as(overrides.user ?? OWNER,
  "select public.academic_release_to_visitors($1,$2,$3,$4,$5,$6,$7,$8)", [
    course.collection, overrides.revision ?? course.revision, overrides.contentHash ?? course.contentHash,
    overrides.observedReady ?? 7, overrides.observedExplained ?? 7, overrides.rationale ?? true,
    overrides.manifest ?? manifestHash(course), overrides.visitorQuestions ?? 5,
  ]);
const isPublic = async (course: Seeded) => (await visitor<{ value: boolean }>("select public.academic_is_public($1) value", [course.collection]))[0].value;
const publicFiles = async (course: Seeded, after: string | null = null, revision = course.revision) =>
  (await visitor<{ value: ListedRow[] }>("select public.academic_public_files($1,$2,$3) value", [course.collection, revision, after]))[0].value;
/** Every object the browser can list in the academic bucket, as a visitor. */
const visibleObjects = async () => (await visitor<{ name: string }>(
  "select name from storage.objects where bucket_id='academic-content' order by name")).map((row) => row.name);
const objectName = (course: Seeded, file: { sha256: string }) => `${course.collection}/${file.sha256}`;
async function visibleOf(course: Seeded) {
  return (await visibleObjects()).filter((name) => name.startsWith(course.collection)).map((name) => name.slice(37)).sort();
}

describe("the visitor copy's shape", () => {
  const withVisitor = (extra: FileRow[]) => [...accountFiles(), ...visitorFiles(), ...extra];
  const refuses = (files: FileRow[], reason: RegExp, options: SeedOptions = {}) =>
    expect(seed({ files, ...options })).rejects.toThrow(reason);

  it("releases a root-level bank with its mirrored root assets folder", async () => {
    const files = [...accountFiles(), ...visitorFiles()]
      .map((file) => ({ ...file, path: file.path.replace("banks/", "") }));
    const course = await seed({ files });
    await release(course);
    expect(await isPublic(course)).toBe(true);
    expect((await publicFiles(course)).map((file) => file.path)).toEqual([
      "visitor/assets/figure.png", "visitor/b1.json", "visitor/catalog.json",
    ]);
    expect(await visibleOf(course)).toContain(FIGURE.sha256);
    expect(await visibleOf(course)).not.toContain(ORIGINAL.sha256);
  });

  it("derives the audience from the path, and refuses anything that is not JSON or a figure", async () => {
    const course = await seed();
    const stored = (await db.query<{ path: string; audience: string }>(
      "select path,audience from public.academic_files where revision_id=$1 order by path", [course.revision])).rows;
    expect(Object.fromEntries(stored.map((row) => [row.path, row.audience]))).toEqual({
      "banks/assets/figure.png": "account", "banks/b1.json": "account", "catalog.json": "account", "originals/source.pdf": "account",
      "visitor/banks/assets/figure.png": "visitors", "visitor/banks/b1.json": "visitors", "visitor/catalog.json": "visitors",
    });
    const shape = /academic_files_visitor_shape/;
    await refuses(withVisitor([{ path: "visitor/notes.txt", sha256: hash("n"), byte_size: 3, mime_type: "text/plain" }]), shape);
    await refuses(withVisitor([{ path: "visitor/original.pdf", ...ORIGINAL }]), shape);
    await refuses(withVisitor([{ path: "visitor/banks/held.emf", sha256: hash("e"), byte_size: 9, mime_type: "image/emf" }]), shape);
    await refuses(withVisitor([{ path: "visitor/banks/assets/figure.json", sha256: hash("j"), byte_size: 9, mime_type: "application/json" }]), shape);
    await refuses(withVisitor([{ path: "visitor/figure.png", ...FIGURE }]), shape); // a figure outside assets/
    await refuses(withVisitor([{ path: "visitor/banks/assets/sub/figure.png", ...FIGURE }]), shape);
    // A differently cased prefix must never be read as an account row.
    for (const path of ["Visitor/banks/b1.json", "VISITOR/banks/b1.json"]) {
      await refuses([...accountFiles(), { path, sha256: hash("x"), byte_size: 4, mime_type: "application/json" }], shape);
    }
    // Nobody writes the audience: it follows the path, and only the path.
    await expect(db.query("update public.academic_files set path='visitor/banks/b1.json' where revision_id=$1 and path='catalog.json'", [course.revision])).rejects.toThrow();
    expect((await db.query("select path from public.academic_files where audience='visitors' and path not like 'visitor/%'")).rows).toEqual([]);
  });

  it("needs the visitor catalog, mirrors account files, and never copies an account file", async () => {
    const [catalog, bank, figure] = visitorFiles();
    await refuses([...accountFiles(), bank, figure], /needs its own catalog/);
    // A visitor file without an account file at the mirrored path.
    await refuses(withVisitor([json("visitor/banks/other.json", "different")]), /must mirror the course files/);
    // A figure that is not the account figure's own bytes: here, the original document's object.
    const figureRow = { path: "visitor/banks/assets/figure.png", sha256: ORIGINAL.sha256, byte_size: PNG_SIZE, mime_type: "image/png" };
    await refuses([...accountFiles(), catalog, bank, figureRow], /must mirror the course files/);
    // The same object under another mime is not the account figure either.
    await refuses([...accountFiles(), catalog, bank, { ...figureRow, sha256: FIGURE.sha256, mime_type: "image/gif" }], /must mirror the course files/);
    // The unfiltered account bank, copied byte for byte under the visitor prefix.
    const accountBank = accountFiles()[1];
    await refuses([...accountFiles(), catalog, { ...accountBank, path: "visitor/banks/b1.json" }, figure], /unfiltered course file/);
    // A course without ready questions keeps exactly catalog plus templates.
    await refuses([...accountFiles(), ...visitorFiles()], /without ready questions carries no visitor copy/, { ready: 0 });
  });

  it("refuses a visitor file that is an account file of an EARLIER revision of the course", async () => {
    const first = await seed();
    const earlierBank = accountFiles()[1];
    const files: FileRow[] = [
      json("catalog.json", "catalog of the second revision"), json("banks/b1.json", "second bank"), json("banks/extra.json", "extra bank"),
      { path: "banks/assets/figure.png", ...FIGURE }, { path: "originals/source.pdf", ...ORIGINAL },
      json("visitor/catalog.json", "visitor catalog of the second revision"), json("visitor/banks/b1.json", "projected second bank"),
      { path: "visitor/banks/assets/figure.png", ...FIGURE },
      { ...earlierBank, path: "visitor/banks/extra.json" }, // mirrors banks/extra.json, but is revision one's bank
    ];
    await refuses(files, /unfiltered course file/, { collection: first.collection });
    // The same file under another path that is not an account object is the projection and is accepted.
    const ok = files.map((file) => file.path === "visitor/banks/extra.json" ? json("visitor/banks/extra.json", "projected extra") : file);
    await expect(seed({ files: ok, collection: first.collection })).resolves.toBeTruthy();
  });

  it("keeps an offer on its own course, whatever a trusted session writes", async () => {
    const [a, b] = [await seed(), await seed()];
    const point = () => db.query("update public.academic_collections set public_revision_id=$1 where id=$2", [b.revision, a.collection]);
    // The guard trigger clears it; with triggers off, the same-course key still refuses it.
    await point();
    expect(await scalar<string | null>("select public_revision_id from public.academic_collections where id=$1", [a.collection])).toBeNull();
    await db.exec("alter table public.academic_collections disable trigger user");
    try { await expect(point()).rejects.toMatchObject({ code: "23503" }); } finally { await db.exec("alter table public.academic_collections enable trigger user"); }
    await db.query("update public.academic_collections set review_status='approved' where id=$1", [a.collection]);
    await db.query("update public.academic_revisions set approved_at=now() where id=$1", [a.revision]);
    // An offer set without a release (an older function, a repair) shows visitors nothing.
    await db.query("update public.academic_collections set public_revision_id=$1 where id=$2", [a.revision, a.collection]);
    expect(await scalar<string>("select public_revision_id from public.academic_collections where id=$1", [a.collection])).toBe(a.revision);
    expect(await isPublic(a)).toBe(false);
    expect(await publicFiles(a)).toEqual([]);
    expect(await visibleOf(a)).toEqual([]);
  });
});

describe("releasing a course to visitors", () => {
  it("shows a question course only after its release, with the visitor count and a hash of the visitor rows", async () => {
    const course = await seed();
    await expect(as(OWNER, "select public.academic_offer_publicly($1,true,$2)", [course.collection, course.revision])).rejects.toMatchObject({ code: "42501" }); // not approved yet
    expect(await isPublic(course)).toBe(false);

    await release(course);
    expect(await isPublic(course)).toBe(true);
    const row = (await visitor<{ value: Array<{ id: string; ready_questions: number }> }>("select public.academic_public_catalog() value"))[0].value
      .find((entry) => entry.id === course.collection)!;
    expect(row.ready_questions).toBe(5); // not the revision's 7
    const [detail] = await visitor<{ value: Record<string, unknown> }>("select public.academic_public_course($1) value", [course.collection]);
    expect(detail.value).toMatchObject({ ready_questions: 5, visitor_manifest_hash: manifestHash(course), current_revision_id: course.revision });
    expect(Object.keys(detail.value).sort()).toEqual(["academic_term", "cohort", "current_revision_id", "id", "module", "ready_questions",
      "source_revision", "template_text", "term", "title", "visitor_manifest_hash"]);
    expect(await scalar<boolean>("select approved_at is not null from public.academic_revisions where id=$1", [course.revision])).toBe(true);
    expect(await scalar<string>("select review_status from public.academic_collections where id=$1", [course.collection])).toBe("approved");
    expect((await db.query("select reviewer_id from public.academic_explanation_attestations where revision_id=$1", [course.revision])).rows).toEqual([{ reviewer_id: OWNER }]);
    const log = (await db.query<{ actor_id: string; offered: boolean }>("select actor_id,offered from public.academic_public_offer_log where collection_id=$1 order by id", [course.collection])).rows;
    expect(log.at(-1)).toEqual({ actor_id: OWNER, offered: true });
    // A question course can no longer be offered by the one-call route, which would skip the copy check.
    await expect(as(OWNER, "select public.academic_offer_publicly($1,true,$2)", [course.collection, course.revision])).rejects.toMatchObject({ code: "0A000" });
    // An approved course is released again without attesting twice.
    await release(course, { observedReady: 1, observedExplained: 0, rationale: false, visitorQuestions: 6 });
    expect(await scalar<number>("select visitor_questions from public.academic_visitor_offers where revision_id=$1", [course.revision])).toBe(6);
  });

  it("keeps the one-call offer for a plan or tracker, and refuses an empty one", async () => {
    const plan = await seed({ ready: 0, files: accountFiles().filter((file) => file.path === "catalog.json"), plan: "T1 - SAMPLE - Course plan:\nWeek 1:\nLecture 1 Example [Lecture]" });
    await db.query("update public.academic_collections set review_status='approved' where id=$1", [plan.collection]);
    await db.query("update public.academic_revisions set approved_at=now() where id=$1", [plan.revision]);
    await as(OWNER, "select public.academic_offer_publicly($1,true,$2)", [plan.collection, plan.revision]);
    expect(await isPublic(plan)).toBe(true);
    const empty = await seed({ ready: 0, files: accountFiles().filter((file) => file.path === "catalog.json"), plan: "  " });
    await db.query("update public.academic_collections set review_status='approved' where id=$1", [empty.collection]);
    await db.query("update public.academic_revisions set approved_at=now() where id=$1", [empty.revision]);
    await expect(as(OWNER, "select public.academic_offer_publicly($1,true,$2)", [empty.collection, empty.revision])).rejects.toMatchObject({ code: "22023" });
  });

  it("refuses every caller, stale claim and unsafe course state", async () => {
    const mine = await seed();
    const refuse = async (code: string, reason: RegExp, overrides: ReleaseArgs, course = mine) =>
      expect(release(course, overrides), JSON.stringify(overrides)).rejects.toMatchObject({ code, message: expect.stringMatching(reason) });
    await refuse("42501", /Reviewer access required/, { user: LEARNER });
    await refuse("42501", /owns this course/, { user: REVIEWER }); // a reviewer who does not own the course
    await expect(visitor("select public.academic_release_to_visitors($1,$2,$3,7,7,true,$4,5)", [mine.collection, mine.revision, mine.contentHash, manifestHash(mine)])).rejects.toEqual(refused("42501"));
    await refuse("40001", /course changed/, { revision: randomUUID() });
    await refuse("40001", /current revision changed/, { contentHash: hash("another content hash") });
    await refuse("40001", /visitor copy changed/, { manifest: hash("a different visitor copy") });
    await refuse("40001", /visitor copy changed/, { manifest: hash("") });
    await refuse("22023", /rationale attestation/, { rationale: false });
    await refuse("22023", /Every ready question/, { observedReady: 6 });
    await refuse("22023", /Every ready question/, { observedExplained: 6 });
    await refuse("22023", /nothing to offer/, { visitorQuestions: 8 });
    await refuse("22023", /nothing to offer/, { visitorQuestions: -1 });
    expect(await isPublic(mine)).toBe(false);

    const bad = async (patch: string) => {
      const course = await seed();
      await db.query(`update public.academic_collections set ${patch} where id=$1`, [course.collection]);
      await refuse("42501", /shared course that is not rejected or withdrawn/, {}, course);
      expect(await isPublic(course)).toBe(false);
    };
    await bad("withdrawn=true");
    await bad("visibility='private'");
    await bad("review_status='rejected'");
    // Only an owner's course; only the current ready revision; only a copy that exists.
    const foreign = await seed({ owner: CONTRIBUTOR, share: false });
    await as(CONTRIBUTOR, "select public.academic_set_visibility($1,'shared')", [foreign.collection]);
    await refuse("42501", /Reviewer access required|owns this course/, {}, foreign);
    const plain = await seed({ files: accountFiles() });
    await refuse("40001", /visitor copy changed/, { manifest: hash("none") }, plain);
    await refuse("40001", /visitor copy changed/, { manifest: "0".repeat(64) }, plain);
    // A revision submitted to community review is released through that review only.
    const community = await seed();
    await db.query("insert into public.academic_community_submissions(collection_id,revision_id,rights_attested_at) values($1,$2,now())", [community.collection, community.revision]);
    await refuse("42501", /exact community revision review/, {}, community);
    // Zero visitor questions is allowed when there is a plan to offer, refused when there is nothing.
    const plansOnly = await seed({ plan: "T1 - SAMPLE - Course plan:\nWeek 1:\nLecture 1 Example [Lecture]" });
    await release(plansOnly, { visitorQuestions: 0 });
    const nothing = await seed({ plan: "   " });
    await refuse("22023", /nothing to offer/, { visitorQuestions: 0 }, nothing);
    await release(nothing, { visitorQuestions: 1 });
  });
});

describe("what a visitor can read", () => {
  it("lists exactly the offered revision's visitor rows, paged, and nothing before the release", async () => {
    const course = await seed();
    expect(await publicFiles(course)).toEqual([]);
    await release(course);
    const listed = await publicFiles(course);
    expect(listed.map((row) => row.path)).toEqual(["visitor/banks/assets/figure.png", "visitor/banks/b1.json", "visitor/catalog.json"]);
    expect(listed.find((row) => row.path === "visitor/catalog.json")).toMatchObject({ mime_type: "application/json" });
    expect(listed.every((row) => row.path.startsWith("visitor/"))).toBe(true);
    expect((await publicFiles(course, "visitor/banks/assets/figure.png")).map((row) => row.path)).toEqual(["visitor/banks/b1.json", "visitor/catalog.json"]);
    expect(await publicFiles(course, null, randomUUID())).toEqual([]);
    expect(await publicFiles({ ...course, collection: randomUUID() })).toEqual([]);
    // The list really is the stored rows, so the hash the visitor recomputes matches the release.
    expect(hash(listed.map((row) => `${row.path}\n${row.sha256}\n${row.byte_size}\n${row.mime_type}\n${row.object_path}\n`).join(""))).toBe(manifestHash(course));
  });

  it("pages a large copy without gaps or repeats", async () => {
    const figures = 510;
    const account: FileRow[] = [], copies: FileRow[] = [];
    for (let index = 0; index < figures; index += 1) {
      const row = { sha256: hash(`figure ${index}`), byte_size: 40, mime_type: "image/png" };
      account.push({ path: `banks/assets/f${String(index).padStart(3, "0")}.png`, ...row });
      copies.push({ path: `visitor/banks/assets/f${String(index).padStart(3, "0")}.png`, ...row });
    }
    const base = accountFiles().filter((file) => file.path !== "banks/assets/figure.png");
    const [catalog, bank] = visitorFiles();
    const course = await seed({ files: [...base, ...account, catalog, bank, ...copies] });
    await release(course);
    const first = await publicFiles(course);
    expect(first).toHaveLength(500);
    const second = await publicFiles(course, first.at(-1)!.path);
    expect(second).toHaveLength(figures + 2 - 500);
    const all = [...first, ...second].map((row) => row.path);
    expect(new Set(all).size).toBe(figures + 2);
    expect(await publicFiles(course, all.at(-1)!)).toEqual([]);
    expect(hash([...first, ...second].map((row) => `${row.path}\n${row.sha256}\n${row.byte_size}\n${row.mime_type}\n${row.object_path}\n`).join(""))).toBe(manifestHash(course));
  });

  it("opens only the visitor objects of the offered course, even under a broad Storage policy", async () => {
    const course = await seed();
    expect(await visibleOf(course)).toEqual([]);
    await release(course);
    // catalog, bank and figure of the visitor copy; the figure is the account figure's own object.
    expect(await visibleOf(course)).toEqual([hash("figure-one"), ...visitorFiles().slice(0, 2).map((file) => file.sha256)].sort());
    const visible = new Set(await visibleObjects());
    for (const file of accountFiles().filter((entry) => entry.path !== "banks/assets/figure.png")) {
      expect(visible.has(objectName(course, file)), file.path).toBe(false);
    }
    // A visitor's object download is the same question as listing it.
    const read = async (file: { sha256: string }) => (await visitor("select name from storage.objects where bucket_id='academic-content' and name=$1", [objectName(course, file)])).length;
    expect(await read(accountFiles()[1])).toBe(0); // the bank with the source text
    expect(await read(ORIGINAL)).toBe(0); // the original document
    expect(await read(visitorFiles()[1])).toBe(1);
    // A name that is not an object path is simply not readable, not an error.
    for (const odd of ["", "x", `${course.collection}/../x`, `${course.collection}/${"a".repeat(64)}`, `${course.collection.toUpperCase()}/${visitorFiles()[1].sha256}`]) {
      expect((await visitor<{ ok: boolean }>("select public.academic_visitor_can_read_object($1) ok", [odd]))[0].ok, odd).toBe(false);
    }
  });

  it("keeps visitors from writing anywhere in the academic bucket", async () => {
    const course = await seed();
    await release(course);
    const name = objectName(course, visitorFiles()[1]);
    await expect(visitor("insert into storage.objects(bucket_id,name) values('academic-content',$1)", [`${course.collection}/${"b".repeat(64)}`])).rejects.toEqual(refused("42501"));
    await visitor("update storage.objects set metadata='{\"size\":1}' where bucket_id='academic-content'");
    await visitor("delete from storage.objects where bucket_id='academic-content'");
    const after = (await db.query<{ name: string; metadata: { size: number } }>("select name,metadata from storage.objects where bucket_id='academic-content' and name=$1", [name])).rows;
    expect(after).toHaveLength(1);
    expect(after[0].metadata.size).not.toBe(1);
    // A different bucket is still under whatever its own policies say.
    await db.query("insert into storage.buckets(id,name) values('fixture-open','fixture-open') on conflict do nothing");
    await visitor("insert into storage.objects(bucket_id,name) values('fixture-open','hello')");
    expect((await visitor("select name from storage.objects where bucket_id='fixture-open'")).length).toBe(1);
  });

  it("stops everything at once when the course is withdrawn, rejected, unshared, replaced or no longer offered", async () => {
    const rows = [
      ["withdrawn", (c: Seeded) => as(OWNER, "select public.academic_withdraw($1,true)", [c.collection])],
      ["rejected", (c: Seeded) => as(OWNER, "select public.academic_review($1,false)", [c.collection])],
      ["unshared", (c: Seeded) => as(OWNER, "select public.academic_set_visibility($1,'private')", [c.collection])],
      ["ended", (c: Seeded) => as(REVIEWER, "select public.academic_offer_publicly($1,false,$2)", [c.collection, c.revision])],
      ["unapproved", (c: Seeded) => db.query("update public.academic_revisions set approved_at=null where id=$1", [c.revision])],
    ] as const;
    for (const [label, end] of rows) {
      const course = await seed();
      await release(course);
      expect(await isPublic(course), label).toBe(true);
      await end(course);
      expect(await isPublic(course), label).toBe(false);
      expect(await publicFiles(course), label).toEqual([]);
      expect(await visibleOf(course), label).toEqual([]);
      // The binding of the old release never comes back by itself.
      await as(OWNER, "select public.academic_set_visibility($1,'shared')", [course.collection]);
      expect(await isPublic(course), `${label} restored`).toBe(false);
    }
    // A replacement upload stops the old offer in the same statement, and needs its own release.
    const replaced = await seed();
    await release(replaced);
    const next = await seed({ collection: replaced.collection, files: [...accountFiles(), json("banks/b2.json", "second"), ...visitorFiles(), json("visitor/banks/b2.json", "projected second")] });
    expect(await isPublic(replaced)).toBe(false);
    expect(await visibleOf(replaced)).toEqual([]);
    expect(await publicFiles(replaced)).toEqual([]);
    expect(await publicFiles(next)).toEqual([]);
    await release(next, { observedReady: 7, observedExplained: 7 });
    expect(await isPublic(next)).toBe(true);
    // Not the old revision's files, and an old visitor row cannot be listed.
    expect(await publicFiles(next, null, replaced.revision)).toEqual([]);
  });

  it("never opens another revision's objects, even when bytes are shared", async () => {
    // Revision one carries a visitor file that the next revision drops.
    const firstOnly = [json("banks/old.json", "old bank"), json("visitor/banks/old.json", "old projection")];
    const first = await seed({ files: [...accountFiles(), ...visitorFiles(), ...firstOnly] });
    await release(first);
    expect(await visibleOf(first)).toContain(hash("old projection"));
    const second = await seed({ collection: first.collection, files: [...accountFiles(), json("banks/b2.json", "later bank"), ...visitorFiles(), json("visitor/banks/b2.json", "later projection")] });
    // The second revision is not released: none of its new objects are visible, and
    // neither are the first revision's, whose offer it ended.
    expect(await visibleOf(first)).toEqual([]);
    expect(await publicFiles(second)).toEqual([]);
    await release(second, { observedReady: 7, observedExplained: 7 });
    const visible = await visibleOf(second);
    expect(visible).toContain(hash("later projection"));
    // The shared figure is in the second copy too; the first revision's own file is not.
    expect(visible).not.toContain(hash("old projection"));
    expect(await publicFiles(second)).toEqual(expect.not.arrayContaining([expect.objectContaining({ path: "visitor/banks/old.json" })]));
    expect((await visitor<{ ok: boolean }>("select public.academic_visitor_can_read_object($1) ok", [objectName(first, { sha256: hash("old projection") })]))[0].ok).toBe(false);
  });

  it("gives signed-in accounts the same reads as before and no more", async () => {
    const course = await seed();
    const learnerRead = () => as(LEARNER, "select path from public.academic_files where revision_id=$1 order by path", [course.revision]);
    const object = (file: { sha256: string }) => as<{ name: string }>(LEARNER, "select name from storage.objects where bucket_id='academic-content' and name=$1", [objectName(course, file)]);
    // Not approved yet: nothing for an ordinary learner.
    await db.query("update public.academic_collections set review_status='pending' where id=$1", [course.collection]);
    expect(await learnerRead()).toEqual([]);
    await release(course);
    expect((await learnerRead()).length).toBe(7);
    expect(await object(accountFiles()[1])).toHaveLength(1);
    expect(await object(ORIGINAL)).toHaveLength(1);
    await as(OWNER, "select public.academic_withdraw($1,true)", [course.collection]);
    expect(await learnerRead()).toEqual([]);
  });

  it("exposes only the intended functions and tables to a visitor", async () => {
    const acl = (await db.query<Record<string, boolean>>(`select
      has_function_privilege('anon','public.academic_public_files(uuid,uuid,text)','execute') files,
      has_function_privilege('anon','public.academic_visitor_can_read_object(text)','execute') object,
      has_function_privilege('anon','public.academic_is_public(uuid)','execute') state,
      has_function_privilege('anon','public.academic_public_catalog(text,text,uuid)','execute') catalog,
      has_function_privilege('anon','public.academic_public_course(uuid)','execute') course,
      has_function_privilege('anon','public.academic_release_to_visitors(uuid,uuid,text,integer,integer,boolean,text,integer)','execute') release,
      has_function_privilege('anon','public.academic_visitor_manifest_hash(uuid)','execute') hash,
      has_function_privilege('authenticated','public.academic_visitor_manifest_hash(uuid)','execute') hash_user,
      has_function_privilege('authenticated','public.academic_release_to_visitors(uuid,uuid,text,integer,integer,boolean,text,integer)','execute') release_user,
      has_function_privilege('anon','public.academic_create_revision(jsonb,text,jsonb,jsonb,text,uuid)','execute') create_anon,
      has_function_privilege('anon','public.academic_offer_publicly(uuid,boolean,uuid)','execute') offer_anon,
      has_table_privilege('anon','public.academic_visitor_offers','select') offers_anon,
      has_table_privilege('authenticated','public.academic_visitor_offers','select') offers_user,
      has_table_privilege('anon','public.academic_files','select') files_anon,
      has_table_privilege('anon','public.academic_public_offer_log','select') log_anon`)).rows[0];
    expect(acl).toEqual({ files: true, object: true, state: true, catalog: true, course: true, release: false, hash: false, hash_user: false,
      release_user: true, create_anon: false, offer_anon: false, offers_anon: false, offers_user: false, files_anon: false, log_anon: false });
    await expect(visitor("select * from public.academic_visitor_offers")).rejects.toEqual(refused("42501"));
    await expect(as(LEARNER, "select * from public.academic_visitor_offers")).rejects.toEqual(refused("42501"));
  });
});

describe("the migration files", () => {
  it("finishes only a visitor successor of the expected current revision", async () => {
    const base = await seed();
    const pending = await seed({ collection: base.collection, finish: false });
    const latest = await seed({ collection: base.collection });
    expect(await scalar("select status from public.academic_revisions where id=$1", [pending.revision])).toBe("uploading");
    await expect(as(OWNER, "select public.academic_finish_visitor_revision($1,$2)", [pending.revision, base.revision]))
      .rejects.toThrow(/changed/);
    expect(await scalar("select current_revision_id from public.academic_collections where id=$1", [base.collection])).toBe(latest.revision);
    await expect(as(LEARNER, "select public.academic_finish_visitor_revision($1,$2)", [pending.revision, latest.revision])).rejects.toEqual(refused("42501"));
    await expect(visitor("select public.academic_finish_visitor_revision($1,$2)", [pending.revision, latest.revision])).rejects.toEqual(refused("42501"));
    const fresh = await seed({ collection: base.collection, finish: false });
    await as(OWNER, "select public.academic_finish_visitor_revision($1,$2)", [fresh.revision, latest.revision]);
    expect(await scalar("select status from public.academic_revisions where id=$1", [fresh.revision])).toBe("ready");
    expect(await scalar("select current_revision_id from public.academic_collections where id=$1", [base.collection])).toBe(fresh.revision);
    await as(OWNER, "select public.academic_finish_visitor_revision($1,$2)", [fresh.revision, latest.revision]);
    expect(await scalar("select current_revision_id from public.academic_collections where id=$1", [base.collection])).toBe(fresh.revision);
  });

  it("refuses a database without the visitor catalog, and Storage drift", async () => {
    const bare = await supabasePlatform();
    try {
      await applyAll(bare, "20261113220000_academic_public_catalog.sql");
      await expect(bare.exec(readFileSync(new URL("20261129120000_academic_visitor_projection.sql", MIGRATIONS), "utf8"))).rejects.toThrow(/Apply 20261113220000/);
      await bare.exec(readFileSync(new URL("20261113220000_academic_public_catalog.sql", MIGRATIONS), "utf8"));
      await bare.exec("drop policy academic_content_anonymous_boundary on storage.objects");
      await bare.exec(readFileSync(new URL("20261129120000_academic_visitor_projection.sql", MIGRATIONS), "utf8"));
      await expect(bare.exec(readFileSync(new URL("20261129120100_academic_visitor_storage_read.sql", MIGRATIONS), "utf8"))).rejects.toThrow(/anonymous_boundary is missing/);
    } finally { await bare.close(); }
  }, 60_000);
});
