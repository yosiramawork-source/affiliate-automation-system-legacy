import { describe, expect, it, vi } from "vitest";

import { createApplicationLifecycle } from "../src/runtime/application-lifecycle.js";

const config = {
  environment: "test" as const,
  host: "127.0.0.1",
  logLevel: "info" as const,
  port: 3000
};

describe("application lifecycle", () => {
  it("verifies the database before listening and closes both resources", async () => {
    const verify = vi.fn(async () => undefined);
    const databaseClose = vi.fn(async () => undefined);
    const listen = vi.fn(async () => "http://127.0.0.1:3000");
    const appClose = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle(
      { close: appClose, listen },
      { close: databaseClose, verify },
      config
    );

    await lifecycle.start();
    await lifecycle.stop();
    await lifecycle.stop();

    expect(verify).toHaveBeenCalledBefore(listen);
    expect(appClose).toHaveBeenCalledOnce();
    expect(databaseClose).toHaveBeenCalledOnce();
  });

  it("cleans up when database verification prevents startup", async () => {
    const failure = new Error("database unavailable");
    const verify = vi.fn(async () => {
      throw failure;
    });
    const databaseClose = vi.fn(async () => undefined);
    const listen = vi.fn(async () => "http://127.0.0.1:3000");
    const appClose = vi.fn(async () => undefined);
    const lifecycle = createApplicationLifecycle(
      { close: appClose, listen },
      { close: databaseClose, verify },
      config
    );

    await expect(lifecycle.start()).rejects.toThrow("database unavailable");

    expect(listen).not.toHaveBeenCalled();
    expect(appClose).toHaveBeenCalledOnce();
    expect(databaseClose).toHaveBeenCalledOnce();
  });
});
