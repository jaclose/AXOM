// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Blob as NativeBlob, File as NativeFile } from "node:buffer";
import JSZip from "jszip";
import { exportSavedWorkCopy, exportStateWithAttachments, lastBackupAt, parseImport } from "./backup";
import { readPortableBackup } from "./backupArchive";
import * as backupArchive from "./backupArchive";
import { closeWorkspace, openEmptyWorkspace } from "./question-content/persistenceHarness.testing";
import {
  ATTACHMENT_EXPORT_KEY, deleteQuestionAttachmentBlobs, getQuestionAttachmentBlob,
  putQuestionAttachmentBlob, type QuestionAttachmentBlobRecord, type QuestionImageAttachment,
} from "./questionAttachments";
import { resetQuestionAttachmentScopeForTests } from "./questionAttachmentScope";
import { backupCoversOpenWorkspace, beginPortableBackupAttempt, resetRefreshRecoveryForTests } from "./refreshRecovery";
import { makeSeed } from "./seed";
import { useStore } from "./store";
import type { QuestionRecord } from "./questions";
import { STORAGE_KEYS } from "./brand";
import { sha256Hex } from "./checksum";
import { deleteSourceOriginal, saveSourceOriginal } from "./decode/sources";
import type { SourceDocument } from "./library";
import { privateReviewMedia } from "./privateLibrary/media";
import { PRIVATE_REVIEW_DOCUMENT } from "./privateLibrary/types";

const attachment: QuestionImageAttachment = {
  id: "figure", blobKey: "export-figure", fileName: "figure.png", mimeType: "image/png",
  byteSize: 4, altText: "Synthetic figure", createdAt: "2026-11-30T10:00:00Z",
  updatedAt: "2026-11-30T10:00:00Z", role: "question",
};
const question = (id: string, image = attachment): QuestionRecord => ({
  id, stem: "Synthetic question", options: [{ key: "A", text: "Answer" }], source: "manual",
  correctKey: "A", status: "unseen", tags: [], attempts: [], notes: "Retain this note",
  attachments: [image], createdAt: attachment.createdAt, updatedAt: attachment.updatedAt,
});
let exported: Blob | undefined;
let filename = "";
let heldSourceOriginal = false;

beforeEach(async () => {
  resetQuestionAttachmentScopeForTests();
  resetRefreshRecoveryForTests();
  await openEmptyWorkspace();
  vi.stubGlobal("Blob", NativeBlob);
  vi.stubGlobal("File", NativeFile);
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL(blob: Blob) { exported = blob; return "blob:integrity-backup"; }
    static revokeObjectURL() {}
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    filename = this.download;
  });
  exported = undefined;
  filename = "";
  heldSourceOriginal = false;
});
afterEach(async () => {
  resetRefreshRecoveryForTests();
  if (heldSourceOriginal) await deleteSourceOriginal("held-export-source");
  await closeWorkspace();
  resetQuestionAttachmentScopeForTests();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("real JSON export and restore coverage", () => {
  it.each([
    "record-size", "blob-size", "record-mime", "blob-mime", "shared-size", "shared-mime",
    "padded-key", "padded-id", "fractional-size", "blank-question", "valid", "shared-valid",
  ] as const)("does not authorize refresh for incompatible image bytes or identities (%s)", async scenario => {
    const image = {
      ...attachment,
      ...(scenario === "padded-key" ? { blobKey: ` ${attachment.blobKey} ` } : {}),
      ...(scenario === "padded-id" ? { id: ` ${attachment.id} ` } : {}),
      ...(scenario === "fractional-size" ? { byteSize: 4.5 } : {}),
    };
    const questions = [question(scenario === "blank-question" ? "" : "first", image)];
    if (scenario.startsWith("shared-")) questions.push(question("second", {
      ...image, id: "second-figure",
      ...(scenario === "shared-size" ? { byteSize: 3 } : {}),
      ...(scenario === "shared-mime" ? { mimeType: "image/jpeg" } : {}),
    }));
    useStore.setState({ ...makeSeed(), questions, documents: [] });
    const record: QuestionAttachmentBlobRecord = {
      blob: new Blob([scenario === "blob-size" ? "AXO" : "AXOM"], {
        type: scenario === "blob-mime" ? "image/jpeg" : "image/png",
      }),
      byteSize: scenario === "record-size" ? 3 : 4,
      mimeType: scenario === "record-mime" ? "image/jpeg" : "image/png",
      questionId: "first", updatedAt: image.updatedAt,
    };
    await putQuestionAttachmentBlob(image.blobKey, record);
    const state = useStore.getState();
    const finish = beginPortableBackupAttempt(state);
    const receipt = await exportStateWithAttachments(state);
    const valid = scenario === "valid" || scenario === "shared-valid";
    expect(finish(receipt)).toBe(valid);
    expect(backupCoversOpenWorkspace()).toBe(valid);
    expect(filename).toMatch(/\.json$/);
    expect(exported).toBeDefined();
    const backup = await readPortableBackup(new File([exported!], filename));
    const raw = JSON.parse(backup.rawText) as Record<string, unknown>;
    if (!valid) {
      expect(receipt.missingBlobKeys).toContain(image.blobKey);
      expect(receipt.attachmentCount).toBe(0);
      expect(raw[ATTACHMENT_EXPORT_KEY]).toBeUndefined();
      expect(raw.questions).toEqual(questions);
      expect(await (await getQuestionAttachmentBlob(image.blobKey))!.blob.text())
        .toBe(scenario === "blob-size" ? "AXO" : "AXOM");
      return;
    }
    expect(receipt.missingBlobKeys).toEqual([]);
    expect(receipt.attachmentCount).toBe(questions.length);
    await deleteQuestionAttachmentBlobs([image.blobKey]);
    const restored = parseImport(backup.rawText);
    await backup.restoreMedia(restored.questions);
    expect(await (await getQuestionAttachmentBlob(image.blobKey))!.blob.text()).toBe("AXOM");
    expect(restored.questions.map(item => item.notes)).toEqual(questions.map(item => item.notes));
  });
});

describe("held review media with an omitted package size", () => {
  it("counts verified omitted sizes before selecting a ZIP backup", async () => {
    const checksum = await sha256Hex("AXOM");
    const key = `private-library:sha256:${checksum}`;
    const review: SourceDocument = {
      id: "held-review", title: "Synthetic held review", fileName: "held.json", fileType: PRIVATE_REVIEW_DOCUMENT,
      rawText: JSON.stringify({ pkg: { questions: [{ id: "held", assets: [{
        id: "held-figure", filename: "held.png", mimeType: "image/png", role: "question", checksum: `sha256:${checksum}`,
      }] }] } }),
      uploadedAt: attachment.createdAt, sizeBytes: 0, tags: [], linkedQuestionSetIds: [], libraryOnly: true,
    };
    useStore.setState({ ...makeSeed(), questions: [], documents: [review] });
    await putQuestionAttachmentBlob(key, {
      blob: new Blob(["AXOM"], { type: "image/png" }), byteSize: 4, mimeType: "image/png",
      questionId: "held", updatedAt: attachment.updatedAt,
    });
    // Exercise the real resolver and exporter with a four-byte threshold,
    // without allocating a 128 MiB fixture just to cross the production cap.
    const measure = backupArchive.mediaBackupBytes;
    const measured: number[] = [];
    vi.spyOn(backupArchive, "mediaBackupBytes").mockImplementation(references => {
      const bytes = measure(references);
      measured.push(bytes);
      return bytes >= 4 ? backupArchive.LARGE_MEDIA_BACKUP_BYTES + 1 : bytes;
    });
    const receipt = await exportStateWithAttachments(useStore.getState());
    expect(measured).toEqual([4]);
    expect(filename).toMatch(/\.zip$/);
    expect(receipt).toMatchObject({ attachmentCount: 1, missingBlobKeys: [], originalCount: 0 });
    const backup = await readPortableBackup(new File([exported!], filename));
    expect(parseImport(backup.rawText).documents[0].rawText).toBe(review.rawText);
  });

  const scenarios = ["valid", "zero", "wrong-size", "wrong-checksum", "wrong-mime", "wrong-identity"] as const;
  it.each(["json", "zip"] as const)("round-trips checksum-verified legacy references through the real %s reader", async format => {
    for (const scenario of scenarios) {
      const checksum = await sha256Hex("AXOM");
      const asset = {
        id: "held-figure", filename: "held.png", mimeType: "image/png", role: "question", questionId: "held",
        checksum: `${scenario === "wrong-identity" ? " " : ""}sha256:${checksum}`,
        ...(scenario === "zero" ? { byteSize: 0 } : scenario === "wrong-size" ? { byteSize: 3 } : {}),
      };
      const review: SourceDocument = {
        id: "held-review", title: "Synthetic held review", fileName: "held.json", fileType: PRIVATE_REVIEW_DOCUMENT,
        rawText: JSON.stringify({ pkg: { questions: [{ id: "held", assets: [asset] }] } }),
        uploadedAt: attachment.createdAt, sizeBytes: 0, tags: [], linkedQuestionSetIds: [], libraryOnly: true,
      };
      const state = makeSeed();
      state.questions = [];
      state.documents = [review];
      if (format === "zip") {
        const original: SourceDocument = {
          ...review, id: "held-export-source", fileName: "source.txt", fileType: "text/plain", rawText: "Source",
          checksum: await sha256Hex("Source"), sizeBytes: 6,
        };
        await saveSourceOriginal(original, new Blob(["Source"], { type: "text/plain" }));
        heldSourceOriginal = true;
        state.documents.push(original);
      }
      useStore.setState(state);
      const key = `private-library:${asset.checksum}`;
      await putQuestionAttachmentBlob(key, {
        blob: new Blob([scenario === "wrong-checksum" ? "BAD!" : "AXOM"], { type: "image/png" }),
        byteSize: 4, mimeType: scenario === "wrong-mime" ? "image/jpeg" : "image/png",
        questionId: "held", updatedAt: attachment.updatedAt,
      });
      const previous = "2026-11-20T12:00:00.000Z";
      localStorage.setItem(STORAGE_KEYS.lastBackupAt, previous);
      const finish = beginPortableBackupAttempt(useStore.getState());
      const receipt = await exportStateWithAttachments(useStore.getState());
      expect(finish(receipt), scenario).toBe(scenario === "valid");
      expect(filename).toMatch(new RegExp(`\\.${format}$`));
      expect(useStore.getState().documents[0].rawText).toBe(review.rawText);
      const file = new File([exported!], filename);
      const backup = await readPortableBackup(file);
      const restored = parseImport(backup.rawText);
      expect(restored.documents[0].rawText).toBe(review.rawText);
      if (scenario !== "valid") {
        expect(receipt.missingBlobKeys, scenario).toContain(key);
        expect(receipt.attachmentCount, scenario).toBe(0);
        expect(lastBackupAt(), scenario).toBe(previous);
      } else {
        expect(receipt.missingBlobKeys).toEqual([]);
        expect(receipt.attachmentCount).toBe(1);
        await deleteQuestionAttachmentBlobs([key]);
        const refs = privateReviewMedia(restored.documents);
        // Neither serialized references nor normal workspace attachments can
        // manufacture the adapter's permission to recover an omitted size.
        await expect(backup.restoreMedia(JSON.parse(JSON.stringify(refs)))).rejects.toThrow("failed validation");
        expect(await backup.restoreMedia(refs)).toMatchObject({ restored: 1 });
        expect(await (await getQuestionAttachmentBlob(key))!.blob.text()).toBe("AXOM");
        await deleteQuestionAttachmentBlobs([key]);
        let changed: Blob;
        if (format === "zip") {
          const zip = await JSZip.loadAsync(new Uint8Array(await file.arrayBuffer()));
          zip.file("media/0", "BAD!");
          const bytes = await zip.generateAsync({ type: "uint8array", compression: "STORE", streamFiles: true });
          changed = new Blob([bytes as BlobPart]);
        } else {
          const raw = JSON.parse(await file.text());
          raw[ATTACHMENT_EXPORT_KEY][0].base64 = btoa("BAD!");
          changed = new Blob([JSON.stringify(raw)]);
        }
        const tampered = await readPortableBackup(new File([changed], filename));
        await expect(tampered.restoreMedia(refs)).rejects.toThrow("failed validation");
        expect(await getQuestionAttachmentBlob(key)).toBeUndefined();
      }
      await deleteQuestionAttachmentBlobs([key]);
      resetRefreshRecoveryForTests();
    }
  });
});

describe("memory-only saved-work copies", () => {
  it.each([false, true])("preserves raw records and classifies incompatible copies (%s)", async incompatible => {
    const state = makeSeed();
    state.questions = [question("first")];
    if (incompatible) state.tasks = [{ id: " padded ", title: "Keep original task", done: false, created: attachment.createdAt }];
    const raw = JSON.stringify(state);
    const previous = "2026-11-20T12:00:00.000Z";
    localStorage.setItem(STORAGE_KEYS.lastBackupAt, previous);
    const open = vi.spyOn(indexedDB, "open");
    exportSavedWorkCopy(state);
    expect(open).not.toHaveBeenCalled();
    expect(lastBackupAt()).toBe(previous);
    expect(filename).toContain(incompatible ? "-recovery-copy-" : "-saved-work-");
    expect(JSON.stringify(state)).toBe(raw);
    const backup = await readPortableBackup(new File([exported!], filename));
    const recovered = JSON.parse(backup.rawText) as Record<string, unknown>;
    expect(recovered._backupScope).toBe("saved-work");
    expect(recovered.tasks).toEqual(state.tasks);
    expect(recovered.questions).toEqual(state.questions);
    if (incompatible) expect(() => parseImport(backup.rawText)).toThrow("noncanonical record identity");
    else expect(parseImport(backup.rawText).questions[0].notes).toBe("Retain this note");
  });
});
