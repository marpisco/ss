import { describe, expect, it } from "vitest";
import { NAME_ALPHABET } from "../src/config";
import { base64UrlSha256, randomToken, sha256Hex, timingSafeEqual } from "../src/lib/crypto";
import { contentDisposition, contentTypeForExtension, normalizeContentType, previewKind } from "../src/lib/mime";
import { decodeFilenameHeader, extensionFor, isValidName, randomName, sanitizeOriginalName } from "../src/lib/names";

describe("randomName", () => {
  it("makes 6 alphabet chars plus the extension", () => {
    expect(randomName("png")).toMatch(/^[A-Za-z0-9]{6}\.png$/);
  });
  it("never leaves the alphabet over 1000 calls with a constant rng", () => {
    const rng = (n: number) => new Uint8Array(n).fill(61);
    for (let i = 0; i < 1000; i++) {
      const base = randomName("x", rng).split(".")[0]!;
      for (const c of base) expect(NAME_ALPHABET).toContain(c);
    }
  });
  it("rejects bytes that would bias the alphabet instead of mapping them", () => {
    let call = 0;
    const rng = (n: number) => new Uint8Array(n).fill(call++ === 0 ? 255 : 0);
    expect(randomName("png", rng)).toBe("AAAAAA.png");
  });
});

describe("isValidName", () => {
  it.each(["Fjwdsg.png", "a.tar.gz"])("accepts %s", (n) => expect(isValidName(n)).toBe(true));
  it.each(["../x", "a/b", ".hidden", "a%2Fb", "", "a".repeat(129), "a\u0000b"])(
    "rejects %j", (n) => expect(isValidName(n)).toBe(false));
});

describe("filename header", () => {
  it("decodes percent-encoding", () => expect(decodeFilenameHeader("%E2%9C%93.png")).toBe("✓.png"));
  it("repairs UTF-8 bytes read as Latin-1", () => expect(decodeFilenameHeader("caf\u00c3\u00a9.png")).toBe("café.png"));
  it("leaves plain names, null and invalid sequences alone", () => {
    expect(decodeFilenameHeader("shot.png")).toBe("shot.png");
    expect(decodeFilenameHeader(null)).toBeNull();
    expect(decodeFilenameHeader("100%.png")).toBe("100%.png");
  });
  it("sanitizes paths and control chars, caps at 200", () => {
    expect(sanitizeOriginalName("..\\..\\evil\u0007.png")).toBe("evil.png");
    expect(sanitizeOriginalName("a".repeat(300))).toHaveLength(200);
  });
});

describe("extensionFor", () => {
  it("uses the lowercase extension", () => expect(extensionFor("Screenshot.PNG", null)).toBe("png"));
  it("falls back to content type, then bin", () => {
    expect(extensionFor("README", "text/plain")).toBe("txt");
    expect(extensionFor(null, null)).toBe("bin");
    expect(extensionFor("a.b/../c.p?g", null)).toBe("bin");
    expect(extensionFor("x.verylongextension", null)).toBe("bin");
  });
});

describe("content types", () => {
  it("maps extensions", () => {
    expect(contentTypeForExtension("png")).toBe("image/png");
    expect(contentTypeForExtension("txt")).toBe("text/plain; charset=utf-8");
    expect(contentTypeForExtension("html")).toBe("text/plain; charset=utf-8");
    expect(contentTypeForExtension("js")).toBe("text/plain; charset=utf-8");
    expect(contentTypeForExtension("mp4")).toBe("video/mp4");
    expect(contentTypeForExtension("zzz")).toBe("application/octet-stream");
  });
  it("keeps svg as an image and turns xml and other script-capable markup into text/plain", () => {
    expect(contentTypeForExtension("svg")).toBe("image/svg+xml");
    expect(contentTypeForExtension("svgz")).toBe("image/svg+xml");
    for (const ext of ["xml", "xsl", "xslt", "xhtml", "xht", "mml"]) {
      expect(contentTypeForExtension(ext), ext).toBe("text/plain; charset=utf-8");
    }
    for (const t of ["text/xml", "application/xml", "application/xhtml+xml", "application/xslt+xml", "text/xsl",
      "application/mathml+xml", "application/rss+xml", "application/atom+xml", "application/ecmascript", "text/ecmascript"]) {
      expect(normalizeContentType(t), t).toBe("text/plain; charset=utf-8");
    }
    expect(normalizeContentType("image/svg+xml")).toBe("image/svg+xml");
  });
  it("normalizes", () => {
    expect(normalizeContentType("text/html")).toBe("text/plain; charset=utf-8");
    expect(normalizeContentType("application/json")).toBe("application/json; charset=utf-8");
    expect(normalizeContentType("image/png")).toBe("image/png");
    expect(normalizeContentType("")).toBe("application/octet-stream");
  });
  it("builds a safe Content-Disposition", () => {
    expect(contentDisposition("café ✓.png")).toBe(
      `inline; filename="caf_ _.png"; filename*=UTF-8''caf%C3%A9%20%E2%9C%93.png`);
    expect(contentDisposition('a"b\\c.png')).toContain('filename="a_b_c.png"');
    expect(contentDisposition("a'()*.png")).toContain("filename*=UTF-8''a%27%28%29%2A.png");
  });
  it("picks a preview kind", () => {
    expect(previewKind("image/png")).toBe("image");
    expect(previewKind("text/plain; charset=utf-8")).toBe("text");
    expect(previewKind("application/pdf")).toBe("none");
  });
});

describe("crypto", () => {
  it("compares in constant shape", () => {
    expect(timingSafeEqual("a", "a")).toBe(true);
    expect(timingSafeEqual("a", "ab")).toBe(false);
    expect(timingSafeEqual("abc", "abd")).toBe(false);
  });
  it("makes the PKCE challenge", async () => {
    expect(await base64UrlSha256("abc")).toBe("ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0");
  });
  it("hashes and makes tokens", async () => {
    expect(await sha256Hex("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    expect(randomToken(32)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });
});
