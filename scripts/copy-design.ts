import { cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { DESIGN_VERSION } from "@marpisco/design";

const from = "node_modules/@marpisco/design/dist";
const to = join("public", "_design", DESIGN_VERSION);

await rm("public/_design", { recursive: true, force: true });
await mkdir(to, { recursive: true });
await cp(join(from, "design.css"), join(to, "design.css"));
await cp(join(from, "fonts"), join(to, "fonts"), { recursive: true });
console.log(`design ${DESIGN_VERSION} copied to ${to}`);
