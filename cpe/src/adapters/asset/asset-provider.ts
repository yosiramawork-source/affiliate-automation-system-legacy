import type {
  ProviderAdapter,
  AssetGatherInput,
  AssetEntry
} from "../../types.js";

export interface AssetProvider extends ProviderAdapter {
  gatherProductAssets(input: AssetGatherInput): Promise<AssetEntry[]>;
}
