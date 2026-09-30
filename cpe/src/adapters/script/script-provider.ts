import type {
  ProviderAdapter,
  StrategyInput,
  ContentStrategy,
  ScriptCandidate,
  ChampionScript
} from "../../types.js";

export interface ScriptProvider extends ProviderAdapter {
  generateStrategy(input: StrategyInput): Promise<ContentStrategy>;
  generateCandidates(
    strategy: ContentStrategy,
    input: StrategyInput,
    count?: number
  ): Promise<ScriptCandidate[]>;
  rankAndSelect(candidates: ScriptCandidate[]): Promise<ChampionScript>;
}
