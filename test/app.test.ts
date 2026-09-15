import { afterEach, describe, expect, it } from "vitest";

import { buildApp } from "../src/app.js";
import { loadRuntimeConfig } from "../src/config/runtime.js";

describe("application baseline", () => {
  const applications: ReturnType<typeof buildApp>[] = [];

  afterEach(async () => {
    await Promise.all(applications.map(async (app) => app.close()));
    applications.length = 0;
  });

  it("creates a Fastify instance without domain routes", async () => {
    const app = buildApp(loadRuntimeConfig({}));
    applications.push(app);

    await app.ready();

    expect(app.printRoutes()).toBe("");
  });

  it("loads valid runtime configuration", () => {
    expect(
      loadRuntimeConfig({
        HOST: "0.0.0.0",
        PORT: "3001",
        LOG_LEVEL: "debug"
      })
    ).toEqual({
      host: "0.0.0.0",
      port: 3001,
      logLevel: "debug"
    });
  });

  it("rejects an invalid port", () => {
    expect(() => loadRuntimeConfig({ PORT: "0" })).toThrow(
      "PORT must be an integer between 1 and 65535."
    );
  });
});
