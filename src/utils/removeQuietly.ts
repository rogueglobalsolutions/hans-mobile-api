import fs from "fs";

/**
 * Deletes a temporary file without ever throwing: a file that cannot be removed (Windows can
 * hold a lock on it for a moment) must not turn a finished upload into an error. Logged instead.
 */
export function removeQuietly(filePath: string) {
  try {
    fs.rmSync(filePath, { force: true });
  } catch (err) {
    console.error("Could not remove temporary file:", filePath, err instanceof Error ? err.message : err);
  }
}
