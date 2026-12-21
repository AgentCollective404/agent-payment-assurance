import { describe, expect, it } from "vitest";
import { testApp } from "./helpers.js";

describe("icon", () => {
  it("serves a 256x256 PNG at /icon.png", async () => {
    const harness = await testApp();
    const response = await harness.app.inject({ method: "GET", url: "/icon.png" });
    expect(response.statusCode).toBe(200);
    expect(response.headers["content-type"]).toMatch(/^image\/png/);
    const bytes = response.rawPayload;
    expect(bytes.subarray(0, 8)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    expect(bytes.readUInt32BE(16)).toBe(256);
    expect(bytes.readUInt32BE(20)).toBe(256);
    await harness.close();
  });
});
