import { safeLibraryPath } from "../privateLibrary/install";

/** Map a reviewed bank's figure to its immutable package path. Root-level
 * bank.json is supported; blindly slicing at index -1 corrupts the path. */
export function academicAssetPath(bankFile: string, filename: string): string {
  safeLibraryPath(bankFile); safeLibraryPath(filename);
  const index = bankFile.lastIndexOf("/");
  const prefix = index === -1 ? "" : bankFile.slice(0, index + 1);
  return safeLibraryPath(`${prefix}assets/${filename}`);
}
