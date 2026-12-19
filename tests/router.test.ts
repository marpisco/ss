import { describe, expect, it } from "vitest";
import { matchRoute, type Route } from "../src/router";

const CDN = "cdn.marcopisco.com";
const SS = "ss.nvld.dev";
const nf: Route = { kind: "notFound" };

describe("matchRoute on the ss host", () => {
  it.each<[string, string, Route]>([
    ["GET", "/u/Fjwdsg.png", { kind: "u", value: "Fjwdsg.png" }],
    ["GET", "/view/Fjwdsg.png", { kind: "view", value: "Fjwdsg.png" }],
    ["POST", "/view/Fjwdsg.png", { kind: "viewUnlock", value: "Fjwdsg.png" }],
    ["GET", "/view/Fjwdsg.png/file", { kind: "viewFile", value: "Fjwdsg.png" }],
    ["GET", "/raw/Fjwdsg.png", { kind: "raw", value: "Fjwdsg.png" }],
    ["GET", "/r/Fjwdsg.png", { kind: "raw", value: "Fjwdsg.png" }],
    ["GET", "/go/abc123", { kind: "go", value: "abc123" }],
    ["POST", "/go/abc123", { kind: "goUnlock", value: "abc123" }],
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
  ])("%s %s", (method, path, route) => expect(matchRoute(SS, method, path, CDN)).toEqual(route));

  it.each<[string, string]>([
    ["GET", "/api/upload"], ["POST", "/u/x"], ["GET", "/auth/logout"], ["POST", "/raw/x"],
    ["GET", "/view/..%2Fx"], ["GET", "/view/a%00b"], ["GET", "/view/.env"], ["GET", "/view/a/b"],
    ["GET", "/view/Fjwdsg.png/"], ["GET", "/u/"], ["GET", "/view/%E0%A4%A"], ["GET", "/nope"],
  ])("%s %s is notFound", (method, path) => expect(matchRoute(SS, method, path, CDN)).toEqual(nf));

  it("keeps the case of names", () => {
    expect(matchRoute(SS, "GET", "/view/fjwdsg.png", CDN)).toEqual({ kind: "view", value: "fjwdsg.png" });
  });
  it("treats an unknown host like ss", () => {
    expect(matchRoute("localhost:18789", "GET", "/dashboard", CDN)).toEqual({ kind: "dashboard", path: "/dashboard" });
  });
});

describe("matchRoute on the cdn host", () => {
  it.each<[string, string, Route]>([
    ["GET", "/u/A.png", { kind: "u", value: "A.png" }],
    ["GET", "/view/A.png", { kind: "view", value: "A.png" }],
    ["GET", "/raw/A.png", { kind: "raw", value: "A.png" }],
    ["GET", "/r/A.png", { kind: "raw", value: "A.png" }],
    ["GET", "/go/abc", { kind: "go", value: "abc" }],
    ["POST", "/api/upload", { kind: "upload" }],
    ["GET", "/robots.txt", { kind: "robots" }],
  ])("%s %s", (method, path, route) => expect(matchRoute(CDN, method, path, CDN)).toEqual(route));

  it.each<[string, string]>([
    ["GET", "/dashboard"], ["GET", "/auth/login"], ["POST", "/api/user/urls"], ["GET", "/"],
  ])("%s %s is notFound", (method, path) => expect(matchRoute(CDN, method, path, CDN)).toEqual(nf));
});
