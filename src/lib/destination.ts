import { MAX_DESTINATION_LENGTH } from "../config";

/** http(s) only, parseable, not absurdly long. Returns the normalized destination or null. */
export function validateDestination(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > MAX_DESTINATION_LENGTH) return null;
  try {
    const url = new URL(raw);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}
