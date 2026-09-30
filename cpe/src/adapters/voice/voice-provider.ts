import type {
  ProviderAdapter,
  VoiceSynthesisInput,
  AudioArtifact
} from "../../types.js";

export interface VoiceProvider extends ProviderAdapter {
  synthesize(input: VoiceSynthesisInput): Promise<AudioArtifact>;
}
