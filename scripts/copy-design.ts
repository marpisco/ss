import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DESIGN_VERSION } from "@marpisco/design";

const from = "node_modules/@marpisco/design/dist";
const to = join("public", "_design", DESIGN_VERSION);

await rm("public/_design", { recursive: true, force: true });
await mkdir(to, { recursive: true });
await cp(join(from, "design.css"), join(to, "design.css"));
await cp(join(from, "fonts"), join(to, "fonts"), { recursive: true });
// the instance's theme, unversioned next to the design so every page can load it (see public/_headers for its cache)
await cp("theme.css", join("public", "_design", "theme.css"));
console.log(`design ${DESIGN_VERSION} and theme.css copied to public/_design`);
