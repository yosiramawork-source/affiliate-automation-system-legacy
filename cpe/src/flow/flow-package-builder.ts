import * as fs from "node:fs";
import * as path from "node:path";
import * as crypto from "node:crypto";
import type {
  ChampionScript,
  AudioArtifact,
  AssetEntry,
  ContentStrategy,
  FlowProductionPackage,
  FlowShotItem,
  FlowAssetRequirement
} from "../types.js";

export interface FlowPackageBuildInput {
  production_job_id: string;
  content_version_id: string;
  product_name: string;
  champion_script: ChampionScript;
  voice_artifact: AudioArtifact;
  assets: AssetEntry[];
  content_strategy?: ContentStrategy;
  output_dir?: string;
}

export class FlowPackageBuilder {
  /**
   * Build a complete, structured FlowProductionPackage ready for operator execution in Google Flow.
   */
  static build(input: FlowPackageBuildInput): FlowProductionPackage {
    const packageId = `flow_pkg_${crypto.randomUUID().slice(0, 8)}`;
    const {
      production_job_id,
      content_version_id,
      product_name,
      champion_script,
      voice_artifact,
      assets
    } = input;

    // 1. Craft generative video prompt for Google Flow
    const flowGenerationPrompt = [
      `Vertical 9:16 portrait video, cinematic commercial showcase for ${product_name}.`,
      `Hook: "${champion_script.hook_line}".`,
      `Style: Photorealistic textures, high clarity, dynamic studio lighting, crisp product details, modern lifestyle aesthetic.`,
      `Action: Close-up beauty shots of ${product_name}, smooth motion tracking product features in active use, clean background depth of field.`,
      `Camera: Fluid camera panning and subtle dolly-in, stable 30fps motion without warping or artifacts.`
    ].join(" ");

    // 2. Break down into 4 scene shots matching short-form video pacing
    const totalDuration = champion_script.estimated_duration_sec || 15;
    const shot1Duration = Math.round(totalDuration * 0.2) || 3;
    const shot2Duration = Math.round(totalDuration * 0.25) || 4;
    const shot3Duration = Math.round(totalDuration * 0.35) || 5;
    const shot4Duration = Math.max(2, totalDuration - shot1Duration - shot2Duration - shot3Duration);

    const scenePlan: FlowShotItem[] = [
      {
        shot_index: 1,
        segment_title: "Hook",
        duration_sec: shot1Duration,
        visual_prompt: `Dynamic high-energy opening hook showcasing ${product_name} solving a core problem. Vibrant visual punch.`,
        camera_movement: "Fast push-in to product highlight",
        narration_text: champion_script.hook_line
      },
      {
        shot_index: 2,
        segment_title: "Context & Problem",
        duration_sec: shot2Duration,
        visual_prompt: `Relatable problem scenario transitioning into introduction of ${product_name}. Realistic lighting.`,
        camera_movement: "Slow orbit around product or context subject",
        narration_text: champion_script.script_text.slice(0, Math.floor(champion_script.script_text.length / 2))
      },
      {
        shot_index: 3,
        segment_title: "Solution & Demo",
        duration_sec: shot3Duration,
        visual_prompt: `Feature demonstration and crisp macro close-up of ${product_name} in practical action. High clarity.`,
        camera_movement: "Macro slide with shallow depth of field",
        narration_text: champion_script.script_text.slice(Math.floor(champion_script.script_text.length / 2))
      },
      {
        shot_index: 4,
        segment_title: "Call to Action (CTA)",
        duration_sec: shot4Duration,
        visual_prompt: `Hero product packshot with clean backdrop, gesturing towards purchase action.`,
        camera_movement: "Slow pull-back to full hero shot",
        narration_text: champion_script.cta_text
      }
    ];

    // 3. Map asset requirements
    const assetRequirements: FlowAssetRequirement[] = assets.map((asset, idx) => ({
      asset_id: `asset_${idx + 1}`,
      source_reference: asset.source_reference,
      local_path: asset.asset_ref,
      provenance: {
        source_type: asset.source_type,
        rights_status: asset.rights_status
      }
    }));

    // 4. Production instructions for operator
    const productionInstructions = [
      "1. Buka aplikasi / antarmuka Google Flow (https://labs.google/flow) di browser Anda.",
      "2. Atur format proyek ke rasio aspek 9:16 (Portrait / Vertical) dengan target durasi ~15 detik.",
      "3. Salin teks dari 'flow_generation_prompt' di paket ini dan masukkan ke kolom input prompt Google Flow.",
      "4. (Opsional) Jika antarmuka mendukung input gambar referensi, unggah gambar dari daftar 'asset_requirements' paket ini.",
      "5. Tekan tombol 'Generate' di Google Flow untuk memproses video.",
      "6. Setelah selesai, periksa hasil render dan klik tombol 'Download' untuk mengunduh file MP4.",
      "7. Simpan file MP4 dan serahkan kembali ke CPE melalui perintah ingestion (CLI atau n8n).",
      "8. CPE akan secara otomatis membakar overlay #afiliasi, mensinkronkan audio voiceover, dan menjalankan 9 gerbang Automated QC."
    ];

    return {
      package_id: packageId,
      production_job_id,
      content_version_id,
      product_name,
      aspect_ratio: "9:16",
      target_resolution: "1080x1920",
      champion_script,
      flow_generation_prompt: flowGenerationPrompt,
      scene_plan: scenePlan,
      asset_requirements: assetRequirements,
      voice_audio_path: voice_artifact.local_path,
      disclosure: {
        required: true,
        text: champion_script.disclosure_text || "#afiliasi",
        placement: "bottom_center"
      },
      production_instructions: productionInstructions,
      created_at: new Date().toISOString()
    };
  }

  /**
   * Save the FlowProductionPackage and human-readable instructions to disk.
   */
  static saveToDisk(
    pkg: FlowProductionPackage,
    targetDir?: string
  ): { packageJsonPath: string; instructionsPath: string } {
    const baseDir =
      targetDir ||
      path.resolve(process.cwd(), "cpe/output/flow-packages", pkg.production_job_id);

    fs.mkdirSync(baseDir, { recursive: true });

    const packageJsonPath = path.join(baseDir, "flow-production-package.json");
    fs.writeFileSync(packageJsonPath, JSON.stringify(pkg, null, 2), "utf-8");

    const instructionsText = [
      `================================================================================`,
      `GOOGLE FLOW PRODUCTION PACKAGE - ${pkg.product_name.toUpperCase()}`,
      `Job ID: ${pkg.production_job_id} | Version: ${pkg.content_version_id}`,
      `Created: ${pkg.created_at}`,
      `================================================================================`,
      ``,
      `[1] PROMPT UNTUK GOOGLE FLOW:`,
      `--------------------------------------------------------------------------------`,
      pkg.flow_generation_prompt,
      `--------------------------------------------------------------------------------`,
      ``,
      `[2] DETAIL SCENE & SHOT PLAN:`,
      ...pkg.scene_plan.map(
        (shot) =>
          `* Shot ${shot.shot_index} [${shot.segment_title}] (${shot.duration_sec}s):\n` +
          `  - Visual: ${shot.visual_prompt}\n` +
          `  - Camera: ${shot.camera_movement}\n` +
          `  - Voice : "${shot.narration_text}"`
      ),
      ``,
      `[3] PETUNJUK OPERATOR:`,
      ...pkg.production_instructions,
      ``,
      `[4] ASSET REFERENSI TERSEDIA:`,
      ...pkg.asset_requirements.map(
        (a) => `* Asset ID: ${a.asset_id} | Ref: ${a.source_reference} | Path: ${a.local_path}`
      ),
      ``,
      `[5] AUDIO VOICEOVER SIAP PAKAI:`,
      `* Path: ${pkg.voice_audio_path}`,
      `================================================================================`
    ].join("\n");

    const instructionsPath = path.join(baseDir, "production-instructions.txt");
    fs.writeFileSync(instructionsPath, instructionsText, "utf-8");

    return { packageJsonPath, instructionsPath };
  }
}
