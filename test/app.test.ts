import { afterEach, describe, expect, it } from "vitest";

import { ApplicationError } from "../src/application/errors/application-error.js";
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

    expect(app.printRoutes()).not.toMatch(/GET|POST|PUT|PATCH|DELETE/);
  });

  it("loads valid runtime configuration", () => {
    expect(
      loadRuntimeConfig({
        HOST: "0.0.0.0",
        PORT: "3001",
        LOG_LEVEL: "debug"
      })
    ).toEqual({
      environment: "development",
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

  it("returns a safe response for an expected application error", async () => {
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    app.get("/expected-error", async () => {
      throw new ApplicationError({
        code: "invalid_request",
        message: "The request is invalid.",
        statusCode: 400
      });
    });

    const response = await app.inject({
      headers: { "x-request-id": "request_1234" },
      method: "GET",
      url: "/expected-error"
    });

    expect(response.statusCode).toBe(400);
    expect(response.headers["x-request-id"]).toBe("request_1234");
    expect(response.json()).toEqual({
      error: {
        code: "invalid_request",
        message: "The request is invalid.",
        requestId: "request_1234"
      }
    });
  });

  it("does not expose internal error details", async () => {
    const app = buildApp(loadRuntimeConfig({ NODE_ENV: "test" }));
    applications.push(app);
    app.get("/unexpected-error", async () => {
      throw new Error("postgresql://affiliate:secret@database.example/affiliate");
    });

    const response = await app.inject({ method: "GET", url: "/unexpected-error" });

    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain("secret");
    expect(response.body).not.toContain("database.example");
    expect(response.json().error.code).toBe("internal_error");
  });
});
