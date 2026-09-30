import * as fs from "node:fs";
import { parseYaml } from "./yaml-parser.js";
import type {
  ProviderCapability,
  ProviderState,
  ProviderAvailability,
  ProviderAdapter,
  ProvidersConfig,
  CapabilityConfig
} from "../types.js";

export class ProviderRegistry {
  private config: ProvidersConfig;
  private adapters: Map<string, ProviderAdapter> = new Map();

  constructor(config: ProvidersConfig) {
    this.config = config;
  }

  static fromYamlFile(filePath: string): ProviderRegistry {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Provider configuration file not found at ${filePath}`);
    }
    const content = fs.readFileSync(filePath, "utf-8");
    const raw = parseYaml(content) as unknown as ProvidersConfig;
    if (!raw || !raw.providers) {
      throw new Error(`Invalid provider configuration in ${filePath}: missing 'providers' root`);
    }
    return new ProviderRegistry(raw);
  }

  static fromConfig(config: ProvidersConfig): ProviderRegistry {
    return new ProviderRegistry(config);
  }

  registerAdapter(adapter: ProviderAdapter): void {
    const key = `${adapter.capability}:${adapter.providerId}`;
    this.adapters.set(key, adapter);
  }

  getAdapter(capability: ProviderCapability, providerId: string): ProviderAdapter | undefined {
    return this.adapters.get(`${capability}:${providerId}`);
  }

  getCapabilityConfig(capability: ProviderCapability): CapabilityConfig | undefined {
    return this.config.providers[capability];
  }

  getConfig(): ProvidersConfig {
    return this.config;
  }

  /**
   * Determine the highest-priority configured provider ID for a capability.
   */
  getActiveProviderId(capability: ProviderCapability): string | null {
    const capConfig = this.getCapabilityConfig(capability);
    if (!capConfig || !capConfig.enabled) {
      return null;
    }
    if (Array.isArray(capConfig.priority) && capConfig.priority.length > 0) {
      return capConfig.priority[0];
    }
    const adapterKeys = Object.keys(capConfig.adapters || {});
    return adapterKeys.length > 0 ? adapterKeys[0] : null;
  }

  /**
   * Query the live runtime availability of the active provider for a capability.
   * If disabled in config -> state is "disabled".
   * If adapter not registered or throws -> state is "unavailable".
   */
  async checkCapabilityAvailability(
    capability: ProviderCapability,
    providerIdOverride?: string
  ): Promise<{ providerId: string | null; availability: ProviderAvailability }> {
    const capConfig = this.getCapabilityConfig(capability);
    if (!capConfig || !capConfig.enabled) {
      return {
        providerId: null,
        availability: {
          state: "disabled",
          quota_remaining: null,
          detail: `Capability '${capability}' is disabled in configuration`
        }
      };
    }

    const providerId = providerIdOverride || this.getActiveProviderId(capability);
    if (!providerId) {
      return {
        providerId: null,
        availability: {
          state: "disabled",
          quota_remaining: null,
          detail: `No provider configured for capability '${capability}'`
        }
      };
    }

    const adapter = this.getAdapter(capability, providerId);
    if (!adapter) {
      // Adapter is enabled in config but no runtime adapter was registered
      return {
        providerId,
        availability: {
          state: "unavailable",
          quota_remaining: null,
          detail: `Adapter '${providerId}' for '${capability}' is not registered in runtime`
        }
      };
    }

    try {
      const availability = await adapter.checkAvailability();
      return { providerId, availability };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      return {
        providerId,
        availability: {
          state: "unavailable",
          quota_remaining: null,
          detail: `Health check threw: ${msg}`
        }
      };
    }
  }

  /**
   * Check all capabilities in parallel.
   */
  async checkAllAvailability(): Promise<
    Record<ProviderCapability, { providerId: string | null; availability: ProviderAvailability }>
  > {
    const capabilities: ProviderCapability[] = [
      "script",
      "voice",
      "video",
      "image",
      "renderer",
      "storage"
    ];
    const results = await Promise.all(
      capabilities.map(async (cap) => {
        const res = await this.checkCapabilityAvailability(cap);
        return [cap, res] as const;
      })
    );
    return Object.fromEntries(results) as Record<
      ProviderCapability,
      { providerId: string | null; availability: ProviderAvailability }
    >;
  }
}
