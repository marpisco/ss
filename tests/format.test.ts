import { describe, expect, it } from "vitest";
import { formatSize } from "../src/lib/format";

describe("formatSize", () => {
  it.each([
    [512, "512 B"], [1536, "1.5 KiB"], [55574528, "53.0 MiB"], [1073741823, "1024.0 MiB"], [5368709120, "5.0 GiB"],
  ])("%d is %s", (n, text) => expect(formatSize(n)).toBe(text));
});
