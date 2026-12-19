export type ReadBackIssue = { bucket: string; name: string; reason: "missing" | "sha256_mismatch" };

/**
 * After the upload, every object is read back from R2 and compared with the export's sha256.
 * `read` returns the sha256 hex of the stored bytes, or null when the object cannot be read.
 */
export function readBackMismatches(
  expected: Array<{ bucket: string; name: string; sha256: string }>,
  read: (bucket: string, name: string) => string | null,
): ReadBackIssue[] {
  const issues: ReadBackIssue[] = [];
  for (const { bucket, name, sha256 } of expected) {
    const actual = read(bucket, name);
    if (actual === null) issues.push({ bucket, name, reason: "missing" });
    else if (actual !== sha256) issues.push({ bucket, name, reason: "sha256_mismatch" });
  }
  return issues;
}
