import { describe, expect, it } from "vitest";
import { buildSxcu } from "../src/views/sxcu";

const o = { publicBase: "https://ss.nvld.dev", token: "ssu_abc" };

describe("buildSxcu", () => {
  it("files config matches the ShareX shape", () => {
    expect(JSON.parse(buildSxcu("files", o))).toEqual({
      Version: "17.0.0", Name: "ss.nvld.dev", DestinationType: "ImageUploader, TextUploader, FileUploader",
      RequestMethod: "POST", RequestURL: "https://ss.nvld.dev/api/upload",
      Headers: { authorization: "ssu_abc", "X-Filename": "{filename}" }, Body: "Binary", URL: "{json:files[0].url}",
    });
  });
  it("links config posts JSON with {input}", () => {
    const c = JSON.parse(buildSxcu("links", o)) as Record<string, unknown>;
    expect(c).toEqual({
      Version: "17.0.0", Name: "ss.nvld.dev links", DestinationType: "URLShortener", RequestMethod: "POST",
      RequestURL: "https://ss.nvld.dev/api/user/urls", Headers: { authorization: "ssu_abc" }, Body: "JSON",
      Data: '{"destination":"{input}"}', URL: "{json:url}",
    });
  });
});
