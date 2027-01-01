import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const target = path.join(here, "runtime");
await fs.rm(target, { recursive: true, force: true });
await fs.mkdir(target, { recursive: true });
for (const name of ["engine", "research", "core"]) {
  await fs.cp(path.join(root, name), path.join(target, name), { recursive: true });
}
console.log("Prepared device-local Vishn core runtime.");
