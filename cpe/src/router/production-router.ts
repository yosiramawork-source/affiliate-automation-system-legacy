import type {
  ProductionMode,
  ProductionRouterPlan,
  ProviderAssignments,
  ProviderState,
  RuntimeFallbackInput,
  RuntimeFallbackPlan
} from "../types.js";
import { ProviderRegistry } from "./provider-registry.js";

export interface ProductionRouterInput {
  requested_mode: ProductionMode;
  provider_registry: ProviderRegistry;
  fallback_policy?: {
    flow_manual_fallback?: "assisted_ai";
    auto_ai_fallback?: "assisted_ai" | "flow_manual";
    assisted_ai_fallback?: "human";
    human_fallback?: null;
  };
}

function isOperational(state: ProviderState): boolean {
  return state === "available" || state === "degraded";
}

export class ProductionRouter {
  /**
   * Pre-flight routing: evaluate all required provider capabilities before pipeline execution.
   */
  static async routePreFlight(input: ProductionRouterInput): Promise<ProductionRouterPlan> {
    const { requested_mode, provider_registry } = input;
    const checks = await provider_registry.checkAllAvailability();

    const scriptOp = isOperational(checks.script.availability.state);
    const voiceOp = isOperational(checks.voice.availability.state);
    const videoOp = isOperational(checks.video.availability.state);
    const rendererOp = isOperational(checks.renderer.availability.state);
    const storageOp = isOperational(checks.storage.availability.state);

    const assignments: ProviderAssignments = {
      script: scriptOp ? checks.script.providerId : null,
      voice: voiceOp ? checks.voice.providerId : null,
      video: videoOp ? checks.video.providerId : null,
      image: isOperational(checks.image.availability.state) ? checks.image.providerId : null,
      renderer: rendererOp ? checks.renderer.providerId : null,
      storage: storageOp ? checks.storage.providerId : null
    };

    if (requested_mode === "flow_manual") {
      // FLOW_MANUAL requires script, voice, renderer. Video generation is handled manually in Google Flow.
      if (scriptOp && voiceOp && rendererOp) {
        return {
          resolved_mode: "flow_manual",
          downgraded: false,
          downgrade_reason: null,
          provider_assignments: {
            ...assignments,
            video: null
          }
        };
      }

      // Critical AI providers missing -> downgrade to human
      return {
        resolved_mode: "human",
        downgraded: true,
        downgrade_reason: "critical_providers_unavailable",
        provider_assignments: {
          script: null,
          voice: null,
          video: null,
          image: null,
          renderer: assignments.renderer,
          storage: assignments.storage
        }
      };
    }

    if (requested_mode === "auto_ai") {
      if (scriptOp && voiceOp && videoOp && rendererOp) {
        return {
          resolved_mode: "auto_ai",
          downgraded: false,
          downgrade_reason: null,
          provider_assignments: assignments
        };
      }

      // Check if we can downgrade to assisted_ai (video missing/exhausted, but script, voice, renderer OK)
      if (scriptOp && voiceOp && rendererOp) {
        const videoState = checks.video.availability.state;
        const reason =
          videoState === "quota_exhausted"
            ? "video_quota_exhausted"
            : videoState === "rate_limited"
            ? "video_rate_limited"
            : videoState === "disabled"
            ? "video_provider_disabled"
            : "video_provider_unavailable";

        return {
          resolved_mode: "assisted_ai",
          downgraded: true,
          downgrade_reason: reason,
          provider_assignments: {
            ...assignments,
            video: null
          }
        };
      }

      // Critical AI providers missing -> downgrade to human
      return {
        resolved_mode: "human",
        downgraded: true,
        downgrade_reason: "critical_providers_unavailable",
        provider_assignments: {
          script: null,
          voice: null,
          video: null,
          image: null,
          renderer: assignments.renderer,
          storage: assignments.storage
        }
      };
    }

    if (requested_mode === "assisted_ai") {
      if (scriptOp && voiceOp && rendererOp) {
        return {
          resolved_mode: "assisted_ai",
          downgraded: false,
          downgrade_reason: null,
          provider_assignments: {
            ...assignments,
            video: null
          }
        };
      }

      return {
        resolved_mode: "human",
        downgraded: true,
        downgrade_reason: "ai_providers_unavailable",
        provider_assignments: {
          script: null,
          voice: null,
          video: null,
          image: null,
          renderer: assignments.renderer,
          storage: assignments.storage
        }
      };
    }

    // HUMAN mode requested
    return {
      resolved_mode: "human",
      downgraded: false,
      downgrade_reason: null,
      provider_assignments: {
        script: null,
        voice: null,
        video: null,
        image: null,
        renderer: assignments.renderer,
        storage: assignments.storage
      }
    };
  }

  /**
   * Runtime failure fallback: triggered when a provider or stage fails mid-execution.
   * Re-routes remaining stages to a lower mode while preserving already-completed artifacts.
   */
  static routeRuntimeFallback(input: RuntimeFallbackInput): RuntimeFallbackPlan {
    const { current_plan, failed_stage, failure_reason, completed_artifacts = [] } = input;

    if (current_plan.resolved_mode === "auto_ai" && failed_stage === "video") {
      // Fallback from auto_ai to assisted_ai:
      // Video generation failed or exhausted quota mid-run -> downgrade to slideshow rendering.
      // Already completed script, voice, and assets are preserved!
      return {
        resolved_mode: "assisted_ai",
        downgraded: true,
        downgrade_reason: `runtime_video_failure: ${failure_reason}`,
        provider_assignments: {
          ...current_plan.provider_assignments,
          video: null
        },
        fallback_from_stage: failed_stage,
        preserved_artifacts: completed_artifacts
      };
    }

    // If failed in script, voice, asset, or render, or in flow_manual / assisted_ai:
    // Fallback to human production.
    if (
      current_plan.resolved_mode === "auto_ai" ||
      current_plan.resolved_mode === "flow_manual" ||
      current_plan.resolved_mode === "assisted_ai"
    ) {
      return {
        resolved_mode: "human",
        downgraded: true,
        downgrade_reason: `runtime_${failed_stage}_failure: ${failure_reason}`,
        provider_assignments: {
          script: null,
          voice: null,
          video: null,
          image: null,
          renderer: current_plan.provider_assignments.renderer,
          storage: current_plan.provider_assignments.storage
        },
        fallback_from_stage: failed_stage,
        preserved_artifacts: completed_artifacts
      };
    }

    // If already in HUMAN mode, cannot downgrade further
    throw new Error(
      `Cannot fall back further from HUMAN mode: stage '${failed_stage}' failed with: ${failure_reason}`
    );
  }
}
