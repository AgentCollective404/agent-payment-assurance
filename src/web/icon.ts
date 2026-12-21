import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** 256x256 PNG served at GET /icon.png. Copied next to this module in the production build. */
export const ICON_PNG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "icon.png"));
