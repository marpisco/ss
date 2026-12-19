import { describe, expect, it } from "vitest";
import { matchRoute, type Route } from "../src/router";

const NVLD = "nvld.dev";
const SS = "ss.nvld.dev";
const nf: Route = { kind: "notFound" };
const moved: Route = { kind: "moved" };
const route = (host: string, method: string, path: string) => matchRoute(host, method, path, NVLD, SS);

describe("matchRoute on the share host (nvld.dev)", () => {
  it.each<[string, string, Route]>([
    ["GET", "/u/Fjwdsg.png", { kind: "u", value: "Fjwdsg.png" }],
    ["GET", "/view/Fjwdsg.png", { kind: "view", value: "Fjwdsg.png" }],
    ["HEAD", "/view/Fjwdsg.png", { kind: "view", value: "Fjwdsg.png" }],
    ["POST", "/view/Fjwdsg.png", { kind: "viewUnlock", value: "Fjwdsg.png" }],
    ["GET", "/view/Fjwdsg.png/file", { kind: "viewFile", value: "Fjwdsg.png" }],
    ["GET", "/go/abc123", { kind: "go", value: "abc123" }],
    ["POST", "/go/abc123", { kind: "goUnlock", value: "abc123" }],
  ])("%s %s", (method, path, r) => expect(route(NVLD, method, path)).toEqual(r));

  it.each<[string, string]>([
    ["GET", "/"], ["GET", "/robots.txt"], ["GET", "/dashboard"], ["GET", "/auth/login"], ["GET", "/auth/callback"],
    ["POST", "/api/upload"], ["POST", "/api/user/urls"], ["GET", "/raw/Fjwdsg.png"], ["GET", "/r/Fjwdsg.png"],
    ["GET", "/index.html"], ["GET", "/view/a/b"], ["GET", "/u/"],
  ])("%s %s is notFound", (method, path) => expect(route(NVLD, method, path)).toEqual(nf));
});

describe("matchRoute on the ss host", () => {
  it.each<[string, string]>([
    ["GET", "/u/Fjwdsg.png"], ["GET", "/view/Fjwdsg.png"], ["HEAD", "/view/Fjwdsg.png"],
    ["GET", "/view/Fjwdsg.png/file"], ["GET", "/go/abc123"],
  ])("%s %s moved to the share host", (method, path) => expect(route(SS, method, path)).toEqual(moved));

  it.each<[string, string]>([["POST", "/view/Fjwdsg.png"], ["POST", "/go/abc123"]])(
    "%s %s is notFound (a 301 would turn the POST into a GET)", (method, path) => expect(route(SS, method, path)).toEqual(nf),
  );

  it("keeps raw redirects on the ss host", () => {
    expect(route(SS, "GET", "/raw/Fjwdsg.png")).toEqual({ kind: "raw", value: "Fjwdsg.png" });
    expect(route(SS, "GET", "/r/Fjwdsg.png")).toEqual({ kind: "raw", value: "Fjwdsg.png" });
  });

  it("is one host when share and app hosts are equal (local dev): nothing moves", () => {
    expect(matchRoute("localhost", "GET", "/view/A.png", "localhost", "localhost")).toEqual({ kind: "view", value: "A.png" });
    expect(matchRoute("localhost", "GET", "/dashboard", "localhost", "localhost")).toEqual({ kind: "dashboard", path: "/dashboard" });
  });

  it.each<[string, string, Route]>([
    ["POST", "/api/upload", { kind: "upload" }],
    ["POST", "/api/user/urls", { kind: "shorten" }],
    ["GET", "/auth/login", { kind: "login" }],
    ["GET", "/auth/callback", { kind: "callback" }],
    ["POST", "/auth/logout", { kind: "logout" }],
    ["GET", "/dashboard", { kind: "dashboard", path: "/dashboard" }],
    ["GET", "/dashboard/links", { kind: "dashboard", path: "/dashboard/links" }],
    ["POST", "/dashboard/links", { kind: "dashboard", path: "/dashboard/links" }],
    ["GET", "/robots.txt", { kind: "robots" }],
    ["GET", "/", { kind: "root" }],
    ["HEAD", "/raw/Fjwdsg.png", { kind: "raw", value: "Fjwdsg.png" }],
  ])("%s %s", (method, path, expected) => expect(route(SS, method, path)).toEqual(expected));

  it.each<[string, string]>([
    ["GET", "/api/upload"], ["POST", "/u/x"], ["GET", "/auth/logout"], ["POST", "/raw/x"],
    ["GET", "/view/..%2Fx"], ["GET", "/view/a%00b"], ["GET", "/view/.env"], ["GET", "/view/a/b"],
    ["GET", "/view/Fjwdsg.png/"], ["GET", "/u/"], ["GET", "/view/%E0%A4%A"], ["GET", "/nope"],
  ])("%s %s is notFound", (method, path) => expect(route(SS, method, path)).toEqual(nf));

  it("keeps the case of names", () => {
    expect(route(NVLD, "GET", "/view/fjwdsg.png")).toEqual({ kind: "view", value: "fjwdsg.png" });
  });
  it.each(["evil.example", "localhost", "files.nvld.dev", "nvld.dev.evil.example"])("answers nothing on the unknown host %s", (host) => {
    for (const [method, path] of [["GET", "/dashboard"], ["GET", "/"], ["POST", "/api/upload"], ["GET", "/view/A.png"], ["GET", "/raw/A.png"]] as const) {
      expect(matchRoute(host, method, path, NVLD, SS)).toEqual(nf);
    }
  });
});
