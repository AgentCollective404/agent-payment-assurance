import { copyFileSync, mkdirSync } from "node:fs";

mkdirSync("dist/web", { recursive: true });
copyFileSync("src/web/icon.png", "dist/web/icon.png");
console.log("copied src/web/icon.png to dist/web/icon.png");
