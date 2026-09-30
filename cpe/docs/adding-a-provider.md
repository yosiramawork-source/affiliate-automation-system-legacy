# Adding a Provider to Content Production Engine (CPE)

CPE is designed with a strict **provider-agnostic architecture**. No business logic, rendering pipeline, or database schema depends on a specific AI model or third-party API vendor.

---

## 1. Provider Capabilities

CPE supports three core external provider capabilities:
1. `script`: Generates candidate scripts from product catalog data and marketing briefs (e.g., Gemini 3.8 Flash High).
2. `voice`: Synthesizes spoken voiceover audio from approved script narration (e.g., OpenAI TTS `gpt-4o-mini-tts`).
3. `video`: Generates AI video clips for dynamic scenes in `AUTO_AI` mode (e.g., Google Veo `veo-3.1-generate-preview`).

---

## 2. Implementing a Provider Adapter

Every provider implements the base `ProviderAdapter` contract:

```typescript
import { ProviderAdapter, ProviderAvailability } from "../types.js";

export class CustomVideoAdapter implements VideoGenerationProvider {
  readonly providerId = "custom-video";
  readonly capability = "video";

  async checkAvailability(): Promise<ProviderAvailability> {
    // Check credentials, connectivity, and quota status
    if (!process.env.CUSTOM_VIDEO_API_KEY) {
      return {
        state: "unavailable",
        detail: "CUSTOM_VIDEO_API_KEY is not configured"
      };
    }
    return { state: "operational" };
  }

  async generateVideo(input: VideoGenerationInput): Promise<VideoArtifact> {
    // Generate video and return artifact with SHA256 checksum and local path
    ...
  }
}
```

---

## 3. Configuring `cpe/config/providers.yaml`

Register your adapter in `cpe/config/providers.yaml`:

```yaml
providers:
  video:
    enabled: true
    priority:
      - custom-video
      - google-veo
    adapters:
      custom-video:
        model: custom-v1
        api_version: v1
```

---

## 4. Registering in `ProviderRegistry`

Register your adapter instance with the `ProviderRegistry`:

```typescript
import { ProviderRegistry } from "./registry/provider-registry.js";
import { CustomVideoAdapter } from "./adapters/video/custom-video-adapter.js";

const registry = ProviderRegistry.fromYamlFile("cpe/config/providers.yaml");
registry.registerAdapter(new CustomVideoAdapter());
```

---

## 5. Automatic Router & Fallback Integration

Once registered, the `ProductionRouter` automatically integrates the provider:
- **Pre-flight Evaluation**: Checks `checkAvailability()` before starting any job.
- **Graceful Fallbacks**: If the provider returns `quota_exhausted` or `rate_limited`, the router seamlessly downgrades `AUTO_AI` to `ASSISTED_AI` (or `ASSISTED_AI` to `HUMAN`) without losing already completed artifacts (scripts or voice audio).
