import { describe, it, expect } from "vitest";
import * as path from "node:path";
import { ProviderRegistry } from "../cpe/src/router/provider-registry.js";
import { ProductionRouter } from "../cpe/src/router/production-router.js";
import { parseYaml } from "../cpe/src/router/yaml-parser.js";
import type {
  ProviderAdapter,
  ProviderCapability,
  ProviderAvailability
} from "../cpe/src/types.js";

function mockAdapter(
  capability: ProviderCapability,
  providerId: string,
  state: ProviderAvailability["state"] = "available",
  quota: number | null = 100
): ProviderAdapter {
  return {
    capability,
    providerId,
    async checkAvailability(): Promise<ProviderAvailability> {
      return {
        state,
        quota_remaining: quota,
        detail: `Mock ${providerId} is ${state}`
      };
    }
  };
}

describe("CPE Phase 0: YAML Parser & Provider Registry", () => {
  it("parses YAML string with nested objects, arrays, numbers and booleans", () => {
    const yaml = `
providers:
  script:
    enabled: true
    priority:
      - gemini
    adapters:
      gemini:
        model: gemini-3.8-flash-high
        capability: script
`;
    const parsed = parseYaml(yaml) as any;
    expect(parsed.providers.script.enabled).toBe(true);
    expect(parsed.providers.script.priority).toEqual(["gemini"]);
    expect(parsed.providers.script.adapters.gemini.model).toBe("gemini-3.8-flash-high");
  });

  it("loads providers.yaml correctly from filesystem", () => {
    const yamlPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");
    const registry = ProviderRegistry.fromYamlFile(yamlPath);
    const config = registry.getConfig();

    expect(config.providers.script.enabled).toBe(true);
    expect(config.providers.script.priority).toContain("gemini");
    expect(config.providers.voice.enabled).toBe(true);
    expect(config.providers.video.enabled).toBe(true);
    expect(config.providers.image.enabled).toBe(false);
    expect(config.providers.renderer.enabled).toBe(true);
    expect(config.providers.storage.enabled).toBe(true);
  });

  it("returns state='disabled' when capability is disabled in config", async () => {
    const yamlPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");
    const registry = ProviderRegistry.fromYamlFile(yamlPath);

    const imageStatus = await registry.checkCapabilityAvailability("image");
    expect(imageStatus.availability.state).toBe("disabled");
  });

  it("returns state='unavailable' when provider is enabled in config but not registered in runtime", async () => {
    const yamlPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");
    const registry = ProviderRegistry.fromYamlFile(yamlPath);

    // script is enabled in YAML, but we haven't registered any runtime adapter yet
    const scriptStatus = await registry.checkCapabilityAvailability("script");
    expect(scriptStatus.availability.state).toBe("unavailable");
  });

  it("returns live state when adapter is registered", async () => {
    const yamlPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");
    const registry = ProviderRegistry.fromYamlFile(yamlPath);

    registry.registerAdapter(mockAdapter("script", "gemini", "available", 500));
    const scriptStatus = await registry.checkCapabilityAvailability("script");
    expect(scriptStatus.availability.state).toBe("available");
    expect(scriptStatus.availability.quota_remaining).toBe(500);
  });
});

describe("CPE Phase 0: Production Router Pre-flight & Fallback", () => {
  function setupRegistryWithStates(states: {
    script?: ProviderAvailability["state"];
    voice?: ProviderAvailability["state"];
    video?: ProviderAvailability["state"];
    renderer?: ProviderAvailability["state"];
    storage?: ProviderAvailability["state"];
  }) {
    const yamlPath = path.resolve(process.cwd(), "cpe/config/providers.yaml");
    const registry = ProviderRegistry.fromYamlFile(yamlPath);

    if (states.script) {
      registry.registerAdapter(mockAdapter("script", "gemini", states.script));
    }
    if (states.voice) {
      registry.registerAdapter(mockAdapter("voice", "openai-tts", states.voice));
    }
    if (states.video) {
      registry.registerAdapter(mockAdapter("video", "google-veo", states.video));
    }
    if (states.renderer) {
      registry.registerAdapter(mockAdapter("renderer", "ffmpeg-local", states.renderer));
    }
    if (states.storage) {
      registry.registerAdapter(mockAdapter("storage", "local-fs", states.storage));
    }
    return registry;
  }

  it("selects AUTO_AI when all required providers (script, voice, video, renderer) are operational", async () => {
    const registry = setupRegistryWithStates({
      script: "available",
      voice: "available",
      video: "available",
      renderer: "available",
      storage: "available"
    });
    // Enable video in config for this test to simulate Phase 6+
    registry.getConfig().providers.video.enabled = true;

    const plan = await ProductionRouter.routePreFlight({
      requested_mode: "auto_ai",
      provider_registry: registry
    });

    expect(plan.resolved_mode).toBe("auto_ai");
    expect(plan.downgraded).toBe(false);
    expect(plan.provider_assignments.script).toBe("gemini");
    expect(plan.provider_assignments.voice).toBe("openai-tts");
    expect(plan.provider_assignments.video).toBe("google-veo");
    expect(plan.provider_assignments.renderer).toBe("ffmpeg-local");
  });

  it("downgrades AUTO_AI to ASSISTED_AI when video provider is disabled or unavailable", async () => {
    // 1. When video provider is disabled in config
    const registryDisabled = setupRegistryWithStates({
      script: "available",
      voice: "available",
      renderer: "available",
      storage: "available"
    });
    registryDisabled.getConfig().providers.video.enabled = false;

    const planDisabled = await ProductionRouter.routePreFlight({
      requested_mode: "auto_ai",
      provider_registry: registryDisabled
    });

    expect(planDisabled.resolved_mode).toBe("assisted_ai");
    expect(planDisabled.downgraded).toBe(true);
    expect(planDisabled.downgrade_reason).toBe("video_provider_disabled");

    // 2. When video provider is enabled but unavailable
    const registryUnavailable = setupRegistryWithStates({
      script: "available",
      voice: "available",
      renderer: "available",
      storage: "available"
    });
    registryUnavailable.getConfig().providers.video.enabled = true;

    const planUnavailable = await ProductionRouter.routePreFlight({
      requested_mode: "auto_ai",
      provider_registry: registryUnavailable
    });

    expect(planUnavailable.resolved_mode).toBe("assisted_ai");
    expect(planUnavailable.downgraded).toBe(true);
    expect(planUnavailable.downgrade_reason).toBe("video_provider_unavailable");
  });

  it("downgrades AUTO_AI to HUMAN when script provider is unavailable", async () => {
    const registry = setupRegistryWithStates({
      script: "unavailable",
      voice: "available",
      video: "available",
      renderer: "available",
      storage: "available"
    });

    const plan = await ProductionRouter.routePreFlight({
      requested_mode: "auto_ai",
      provider_registry: registry
    });

    expect(plan.resolved_mode).toBe("human");
    expect(plan.downgraded).toBe(true);
    expect(plan.downgrade_reason).toBe("critical_providers_unavailable");
  });

  it("resolves ASSISTED_AI when script, voice, and renderer are available", async () => {
    const registry = setupRegistryWithStates({
      script: "available",
      voice: "available",
      renderer: "available",
      storage: "available"
    });

    const plan = await ProductionRouter.routePreFlight({
      requested_mode: "assisted_ai",
      provider_registry: registry
    });

    expect(plan.resolved_mode).toBe("assisted_ai");
    expect(plan.downgraded).toBe(false);
    expect(plan.provider_assignments.video).toBeNull();
  });

  it("downgrades ASSISTED_AI to HUMAN when voice provider is unavailable", async () => {
    const registry = setupRegistryWithStates({
      script: "available",
      voice: "unavailable",
      renderer: "available",
      storage: "available"
    });

    const plan = await ProductionRouter.routePreFlight({
      requested_mode: "assisted_ai",
      provider_registry: registry
    });

    expect(plan.resolved_mode).toBe("human");
    expect(plan.downgraded).toBe(true);
    expect(plan.downgrade_reason).toBe("ai_providers_unavailable");
  });

  it("handles runtime failure fallback from AUTO_AI mid-pipeline preserving completed artifacts", () => {
    const initialPlan = {
      resolved_mode: "auto_ai" as const,
      downgraded: false,
      downgrade_reason: null,
      provider_assignments: {
        script: "gemini",
        voice: "openai-tts",
        video: "google-veo",
        image: null,
        renderer: "ffmpeg-local",
        storage: "local-fs"
      }
    };

    const fallbackPlan = ProductionRouter.routeRuntimeFallback({
      current_plan: initialPlan,
      failed_stage: "video",
      failure_reason: "Quota exceeded on provider API (429)",
      provider_states: {},
      completed_artifacts: ["champion_script", "voice_audio", "product_assets"]
    });

    expect(fallbackPlan.resolved_mode).toBe("assisted_ai");
    expect(fallbackPlan.downgraded).toBe(true);
    expect(fallbackPlan.fallback_from_stage).toBe("video");
    expect(fallbackPlan.preserved_artifacts).toEqual([
      "champion_script",
      "voice_audio",
      "product_assets"
    ]);
    expect(fallbackPlan.provider_assignments.video).toBeNull();
  });

  it("handles runtime failure fallback from ASSISTED_AI to HUMAN preserving artifacts", () => {
    const initialPlan = {
      resolved_mode: "assisted_ai" as const,
      downgraded: false,
      downgrade_reason: null,
      provider_assignments: {
        script: "gemini",
        voice: "openai-tts",
        video: null,
        image: null,
        renderer: "ffmpeg-local",
        storage: "local-fs"
      }
    };

    const fallbackPlan = ProductionRouter.routeRuntimeFallback({
      current_plan: initialPlan,
      failed_stage: "voice",
      failure_reason: "TTS service unreachable",
      provider_states: {},
      completed_artifacts: ["champion_script"]
    });

    expect(fallbackPlan.resolved_mode).toBe("human");
    expect(fallbackPlan.downgraded).toBe(true);
    expect(fallbackPlan.fallback_from_stage).toBe("voice");
    expect(fallbackPlan.preserved_artifacts).toEqual(["champion_script"]);
  });

  it("routes FLOW_MANUAL correctly: does not require video provider and downgrades to HUMAN if script/voice missing", async () => {
    // Operational script, voice, renderer, storage (no video provider needed)
    const registry = setupRegistryWithStates({
      script: "available",
      voice: "available",
      renderer: "available",
      storage: "available"
    });

    const plan = await ProductionRouter.routePreFlight({
      requested_mode: "flow_manual",
      provider_registry: registry
    });

    expect(plan.resolved_mode).toBe("flow_manual");
    expect(plan.downgraded).toBe(false);
    expect(plan.provider_assignments.script).toBe("gemini");
    expect(plan.provider_assignments.voice).toBe("openai-tts");
    expect(plan.provider_assignments.video).toBeNull();
    expect(plan.provider_assignments.renderer).toBe("ffmpeg-local");

    // When voice is missing, downgrades to human
    const brokenRegistry = setupRegistryWithStates({
      script: "available",
      voice: "unavailable",
      renderer: "available",
      storage: "available"
    });

    const brokenPlan = await ProductionRouter.routePreFlight({
      requested_mode: "flow_manual",
      provider_registry: brokenRegistry
    });

    expect(brokenPlan.resolved_mode).toBe("human");
    expect(brokenPlan.downgraded).toBe(true);
    expect(brokenPlan.downgrade_reason).toBe("critical_providers_unavailable");
  });

  it("handles runtime failure fallback from FLOW_MANUAL to HUMAN preserving artifacts", () => {
    const initialPlan = {
      resolved_mode: "flow_manual" as const,
      downgraded: false,
      downgrade_reason: null,
      provider_assignments: {
        script: "gemini",
        voice: "openai-tts",
        video: null,
        image: null,
        renderer: "ffmpeg-local",
        storage: "local-fs"
      }
    };

    const fallbackPlan = ProductionRouter.routeRuntimeFallback({
      current_plan: initialPlan,
      failed_stage: "voice",
      failure_reason: "TTS synthesis failed",
      provider_states: {},
      completed_artifacts: ["champion_script"]
    });

    expect(fallbackPlan.resolved_mode).toBe("human");
    expect(fallbackPlan.downgraded).toBe(true);
    expect(fallbackPlan.fallback_from_stage).toBe("voice");
    expect(fallbackPlan.preserved_artifacts).toEqual(["champion_script"]);
  });
});
