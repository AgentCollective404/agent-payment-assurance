import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export const canonicalize = require("canonicalize") as (value: unknown) => string | undefined;
