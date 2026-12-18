import { describe, expect, it } from "vitest";
import { classifyIp, assertPublicHttpUrl } from "../src/scan/ssrf.js";
import { SsrfError } from "../src/http/errors.js";
import { testApp } from "./helpers.js";

describe("SSRF guard", () => {
  it.each([
    "127.0.0.1",
    "127.0.0.2",
    "10.1.2.3",
    "192.168.1.9",
    "172.16.0.4",
    "169.254.169.254",
    "0.0.0.0",
    "100.64.0.1",
    "255.255.255.255",
    "::1",
    "fe80::1",
    "fd00::1",
    "::ffff:127.0.0.1",
    "::ffff:7f00:1",
    "::ffff:a9fe:a9fe",
    "::7f00:1",
    "::a9fe:a9fe",
    "64:ff9b::7f00:1",
    "64:ff9b::a9fe:a9fe",
    "64:ff9b::c0a8:101",
    "64:ff9b::808:808",
    "64:ff9b:1::7f00:1",
    "2002:7f00:1::",
    "2002:a9fe:a9fe::",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "fec0::1",
    "100::1",
    "2001:470:1f04:7b5:0:5efe:c0a8:101",
  ])("blocks %s", (ip) => {
    expect(classifyIp(ip)).toBe("blocked");
  });

  it("allows a public address", () => {
    expect(classifyIp("93.184.216.34")).toBe("public");
    expect(classifyIp("2606:4700:4700::1111")).toBe("public");
    expect(classifyIp("::ffff:8.8.8.8")).toBe("public");
    expect(classifyIp("::ffff:808:808")).toBe("public");
    expect(classifyIp("2002:808:808::")).toBe("public");
  });

  it.each([
    "http://127.0.0.1/latest/meta-data",
    "http://localhost/admin",
    "http://169.254.169.254/",
    "http://metadata.google.internal/computeMetadata/v1/",
    "http://10.0.0.5/secret",
    "http://[::1]/",
    "http://[::ffff:127.0.0.1]/",
    "http://[::ffff:7f00:1]/",
    "http://[::ffff:169.254.169.254]/",
    "http://[::ffff:a9fe:a9fe]/",
    "http://[::127.0.0.1]/",
    "http://[::7f00:1]/",
    "http://[64:ff9b::127.0.0.1]/",
    "http://[64:ff9b::a9fe:a9fe]/",
    "http://[64:ff9b:1::7f00:1]/",
    "http://[2002:7f00:1::]/",
    "http://[2002:a9fe:a9fe::]/",
    "file:///etc/passwd",
    "http://user:pass@example.com/",
    "http://2130706433/",
  ])("rejects %s before any fetch", (url) => {
    expect(() => assertPublicHttpUrl(url)).toThrow(SsrfError);
  });

  it("accepts a public http URL", () => {
    expect(assertPublicHttpUrl("https://example.com/resource").hostname).toBe("example.com");
    expect(assertPublicHttpUrl("http://[::ffff:8.8.8.8]/").hostname).toContain("ffff");
    expect(assertPublicHttpUrl("http://[2002:808:808::]/").hostname).toContain("2002");
  });

  it("does not fetch a loopback URL submitted to the scan route", async () => {
    let called = false;
    const harness = await testApp();
    const app = await import("../src/build-app.js").then(({ buildApp }) =>
      buildApp({
        config: harness.config,
        store: harness.store,
        runtime: harness.runtime,
        fetcher: async () => {
          called = true;
          throw new Error("fetcher should not run");
        },
      }),
    );
    await harness.app.close();
    const response = await app.inject({
      method: "POST",
      url: "/v1/scan",
      payload: { url: "http://127.0.0.1:9/secret" },
    });
    expect(response.statusCode).toBe(400);
    expect(called).toBe(false);
    expect(response.json()).toMatchObject({ title: "URL blocked" });
    await app.close();
    await harness.store.close();
  });
});
