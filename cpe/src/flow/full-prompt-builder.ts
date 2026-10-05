import type {
  ScriptCandidate,
  ProductTruth,
  AssetEntry,
  FlowShotItem
} from "../types.js";

export interface FullPromptInput {
  candidate: ScriptCandidate;
  product_name: string;
  assets?: AssetEntry[];
  product_truth?: ProductTruth;
  aspect_ratio?: string;
  target_resolution?: string;
}

export interface AngleVisualProfile {
  title: string;
  hookVisual: string;
  hookCamera: string;
  bodyVisual: string;
  bodyCamera: string;
  demoVisual: string;
  demoCamera: string;
  ctaVisual: string;
  ctaCamera: string;
}

const ANGLE_VISUAL_PROFILES: Record<string, AngleVisualProfile> = {
  problem_solution: {
    title: "Problem Solution",
    hookVisual: "Relatable common struggle transitioning rapidly into product introduction. Dynamic high-contrast visual hook.",
    hookCamera: "Fast push-in to product highlight with snappy focus pull",
    bodyVisual: "Showcasing product effortlessly resolving the core friction point in an authentic user environment.",
    bodyCamera: "Smooth tracking orbit at eye level with realistic lifestyle lighting",
    demoVisual: "Functional demonstration highlighting key build features and quick operation under normal usage conditions.",
    demoCamera: "Macro slide with shallow depth of field focusing on mechanism locks and adjustment joints",
    ctaVisual: "Clean product hero packshot standing sturdy with modern studio background.",
    ctaCamera: "Slow pull-back to full hero framing with soft balanced key lighting"
  },
  social_proof_curation: {
    title: "Social Proof Curation",
    hookVisual: "Community consensus and buyer acclaim visual badge with pristine product hero presentation.",
    hookCamera: "Crisp straight-on dolly push with sharp foreground focus",
    bodyVisual: "Showcasing popular product features frequently praised in verified community buyer feedback.",
    bodyCamera: "Gentle panning shot across product contours with natural daylight ambience",
    demoVisual: "Detailed inspection of durability, finishing quality, and reliable daily operation.",
    demoCamera: "Close-up 45-degree angle sweep capturing premium texture and clean finishes",
    ctaVisual: "Hero product arrangement highlighting package completeness and official quality.",
    ctaCamera: "Stable cinematic hold with subtle dolly-out to display full product posture"
  },
  feature_deepdive: {
    title: "Feature Deep-Dive",
    hookVisual: "Technical beauty shot focusing on intricate industrial design and craftsmanship.",
    hookCamera: "Rapid macro zoom into key mechanical joint and build interface",
    bodyVisual: "Exploration of material construction, structural engineering, and verified product specifications.",
    bodyCamera: "360-degree precision turntable orbit with rim lighting accentuating edges",
    demoVisual: "Step-by-step breakdown of adjustable components, mechanical locking systems, and interface stability.",
    demoCamera: "Extreme close-up glide across tactile surfaces and moving parts",
    ctaVisual: "All components assembled in operational configuration on a minimalist desk surface.",
    ctaCamera: "Slow pedestal rise to high-angle 3/4 showcase shot"
  },
  comparison_alternative: {
    title: "Comparison & Alternative",
    hookVisual: "Side-by-side contrast of cumbersome standard tools versus sleek, efficient product design.",
    hookCamera: "Dynamic whip pan from empty setup directly onto vibrant product placement",
    bodyVisual: "Clear visual illustration of ergonomic advantages and space-saving functional superiority.",
    bodyCamera: "Steady glide lateral track contrasting versatility against conventional bulk",
    demoVisual: "Quick transitions between multiple use configurations demonstrating all-in-one flexibility.",
    demoCamera: "Snappy multi-angle cut simulation with fluid gimbal tilt",
    ctaVisual: "Polished packshot with minimalist props reinforcing smart everyday choice.",
    ctaCamera: "Slow centered pull-back ending on definitive hero freeze"
  },
  beginner_guide: {
    title: "Beginner Guide",
    hookVisual: "Welcoming, frictionless introduction showing instant readiness without complexity.",
    hookCamera: "Inviting level dolly-in toward intuitive product setup",
    bodyVisual: "Clear, approachable demonstration of effortless unfolding and single-action locking.",
    bodyCamera: "Clear eye-level medium shot with warm, reassuring natural lighting",
    demoVisual: "Immediate practical demonstration achieving immediate results with zero guesswork.",
    demoCamera: "Clean over-the-shoulder perspective capturing straightforward handling",
    ctaVisual: "Product ready for immediate creative use next to smartphone or camera.",
    ctaCamera: "Slow zoom-out with gentle upward tilt to full standing product"
  },
  expert_workflow: {
    title: "Expert Workflow",
    hookVisual: "Fast-paced pro creator setup demonstrating speed, stability, and professional efficiency.",
    hookCamera: "Dynamic diagonal track in high-end studio workspace",
    bodyVisual: "Demanding workflow scenario highlighting dependable payload capacity and rigid stability.",
    bodyCamera: "Low-angle heroic track emphasizing structural firmness and steady balance",
    demoVisual: "Precision adjustment under rapid workflow demands without wobble or deflection.",
    demoCamera: "Snappy macro focus-rack between tension dials and ball-head mount",
    ctaVisual: "Product integrated into a complete professional content creator workstation.",
    ctaCamera: "Cinematic pull-back with atmospheric studio backdrop"
  },
  portability_lifestyle: {
    title: "Portability & Lifestyle",
    hookVisual: "Product slipping effortlessly into an everyday backpack or shoulder sling bag.",
    hookCamera: "Top-down overhead shot into backpack compartment followed by swift pull-out",
    bodyVisual: "On-the-go travel and outdoor scenario demonstrating lightweight agility and compact footprint.",
    bodyCamera: "Following camera movement through urban or travel setting with golden hour sunlight",
    demoVisual: "Rapid 5-second deployment from folded travel form to full working height.",
    demoCamera: "Continuous fluid tilt up from ground legs to extended telescopic column",
    ctaVisual: "Product standing gracefully on an outdoor cafe table or scenic viewpoint.",
    ctaCamera: "Slow orbital pan revealing compact stature against scenic depth"
  },
  value_roi: {
    title: "Value & ROI",
    hookVisual: "High-value presentation showing premium tier build quality at accessible practical investment.",
    hookCamera: "Smooth cinematic push-in with rich studio lighting and clean reflections",
    bodyVisual: "Demonstrating multi-purpose utility that replaces multiple individual single-use gadgets.",
    bodyCamera: "Slow panoramic glide highlighting comprehensive multifunction utility",
    demoVisual: "Rigorous daily-use simulation proving enduring build resilience over time.",
    demoCamera: "Close tracking shot along reinforced sections and stress-tested hinges",
    ctaVisual: "Complete package arrangement emphasizing honest value and long-term utility.",
    ctaCamera: "Slow stable hold with balanced lighting illuminating product branding"
  },
  objection_handling: {
    title: "Objection Handling",
    hookVisual: "Direct address of common user skepticism with immediate visual proof of stability and strength.",
    hookCamera: "Firm direct lock-on framing without hesitation or excessive motion",
    bodyVisual: "Close inspection answering durability, weight balance, and grip security questions with physical proof.",
    bodyCamera: "Methodical slow orbit inspecting base spread and locking clamp tightness",
    demoVisual: "Physical demonstration under simulated wind/shake showing zero slippage and reliable balance.",
    demoCamera: "Tight macro tracking the connection plates and anti-slip rubber feet",
    ctaVisual: "Solid, unshakeable product posture verifying buyer confidence.",
    ctaCamera: "Authoritative slow pull-back to wide balanced framing"
  },
  curiosity_hook: {
    title: "Curiosity Hook",
    hookVisual: "Mysterious close-up silhouette revealing hidden multi-functional versatility in motion.",
    hookCamera: "Slow sweeping reveal with dramatic side-lighting and shallow focus",
    bodyVisual: "Unpacking the clever concealed design innovation that makes this model unique among peers.",
    bodyCamera: "Dynamic spiral tracking shot as the mechanism transforms and extends",
    demoVisual: "Demonstrating the standout unexpected feature that solves multiple creator headaches simultaneously.",
    demoCamera: "Macro focus roll right onto the transformation mechanism",
    ctaVisual: "Striking beauty packshot with crisp rim lighting and modern aesthetic background.",
    ctaCamera: "Slow cinematic pull-back centering the hero product"
  }
};

export class FullPromptBuilder {
  /**
   * Resolves visual profile based on angle category.
   */
  public static resolveProfile(angleCategory?: string): AngleVisualProfile {
    const key = (angleCategory || "").toLowerCase().trim();
    if (key && ANGLE_VISUAL_PROFILES[key]) {
      return ANGLE_VISUAL_PROFILES[key];
    }
    // Match partial keywords
    for (const [k, prof] of Object.entries(ANGLE_VISUAL_PROFILES)) {
      if (key.includes(k) || k.includes(key)) {
        return prof;
      }
    }
    return ANGLE_VISUAL_PROFILES.problem_solution;
  }

  /**
   * Splits candidate script text into development and demonstration halves cleanly.
   */
  private static splitScriptBody(scriptText: string): { bodyPart: string; demoPart: string } {
    const cleanText = scriptText.trim();
    const sentences = cleanText.split(/(?<=[.!?])\s+/);
    if (sentences.length >= 2) {
      const mid = Math.ceil(sentences.length / 2);
      return {
        bodyPart: sentences.slice(0, mid).join(" ").trim(),
        demoPart: sentences.slice(mid).join(" ").trim()
      };
    }
    // Fall back to character boundary
    const midIdx = Math.floor(cleanText.length / 2);
    const spaceIdx = cleanText.indexOf(" ", midIdx);
    if (spaceIdx !== -1) {
      return {
        bodyPart: cleanText.slice(0, spaceIdx).trim(),
        demoPart: cleanText.slice(spaceIdx).trim()
      };
    }
    return {
      bodyPart: cleanText,
      demoPart: cleanText
    };
  }

  /**
   * Builds factual specs summary line for visual direction without hallucinating.
   */
  private static extractFactualHighlights(truth?: ProductTruth): string {
    if (!truth || !truth.verified_attributes) {
      return "";
    }
    const specs = Object.entries(truth.verified_attributes)
      .slice(0, 3)
      .map(([k, v]) => `${k}: ${v}`)
      .join(", ");
    return specs ? ` (Verified Specs: ${specs})` : "";
  }

  /**
   * Builds the comprehensive, ready-to-paste Google Flow prompt string.
   */
  public static buildFullPrompt(input: FullPromptInput): string {
    const {
      candidate,
      product_name,
      product_truth,
      aspect_ratio = "9:16",
      target_resolution = "1080x1920"
    } = input;

    const angleCategory = candidate.quality_signals.angle_category || "problem_solution";
    const profile = this.resolveProfile(angleCategory);
    const duration = candidate.estimated_duration_sec || 24;
    const details = candidate.creative_details;

    const hookDur = Math.max(3, Math.round(duration * 0.2));
    const bodyDur = Math.max(4, Math.round(duration * 0.3));
    const demoDur = Math.max(4, Math.round(duration * 0.3));
    const ctaDur = Math.max(3, duration - hookDur - bodyDur - demoDur);

    const tHookEnd = hookDur;
    const tBodyEnd = tHookEnd + bodyDur;
    const tDemoEnd = tBodyEnd + demoDur;
    const tCtaEnd = duration;

    const { bodyPart, demoPart } = this.splitScriptBody(candidate.script_text);
    const factualHighlights = this.extractFactualHighlights(product_truth);
    const disclosure = candidate.disclosure_text || "#afiliasi";

    const realAssets = (input.assets || []).filter(
      (a) =>
        !a.source_reference?.startsWith("placeholder://") &&
        !a.source_reference?.includes("placeholder")
    );
    const assetNote =
      realAssets.length > 0
        ? `\nReference Assets: ${realAssets.length} verified product photo(s) available for visual matching.`
        : "";

    const verifiedSpecsList =
      product_truth?.verified_attributes && Object.keys(product_truth.verified_attributes).length > 0
        ? Object.entries(product_truth.verified_attributes)
            .map(([k, v]) => `${k}: ${v}`)
            .join(" | ")
        : "Spesifikasi: Mengikuti data fisik terverifikasi produk";

    const lines: string[] = [
      `Vertical ${aspect_ratio} portrait video, cinematic commercial showcase for ${product_name}.`,
      `Total duration: ~${duration} seconds. Target resolution: ${target_resolution} (Aspect Ratio ${aspect_ratio}).`,
      `Creative Angle: ${profile.title}.${assetNote}`,
      ``,
      `================================================================================`,
      `[1. CREATIVE CONCEPT]`,
      `Angle Name: ${details?.angle_name || profile.title}`,
      `Creative Hypothesis: ${details?.creative_idea || "Visual dynamic demonstration highlighting practical utility"}`,
      `Target Audience: ${details?.target_audience || "Mobile Content Creators & Buyers"}`,
      `Core Strategy: ${details?.why_compelling || "Menonjolkan kepraktisan dan keunggulan fungsional produk"}`,
      ``,
      `[2. PRODUCT CONTEXT]`,
      `Product Name: ${product_name}`,
      `Brand & Category: ${product_truth?.brand || "Brand Resmi"} - ${product_truth?.category || "Peralatan Kreator"}`,
      `Verified Product Specifications: ${verifiedSpecsList}`,
      ``,
      `[3. HOOK (0-${tHookEnd}s) - SCENE 1]`,
      `HOOK (0-${tHookEnd}s):`,
      `Tujuan Scene: Menarik atensi penonton dalam 3 detik pertama dengan visual punch pengait masalah`,
      `Visual Direction: ${profile.hookVisual}`,
      `Camera Movement: ${profile.hookCamera}`,
      `Narration: "${candidate.hook_line}"`,
      `Durasi: ${hookDur} detik`,
      ``,
      `[4. DEVELOPMENT / BODY & PROBLEM (${tHookEnd}-${tBodyEnd}s) - SCENE 2]`,
      `DEVELOPMENT / BODY (${tHookEnd}-${tBodyEnd}s):`,
      `Tujuan Scene: Memperlihatkan friksi nyata atau kebutuhan kontekstual target audiens`,
      `Visual Direction: ${profile.bodyVisual}${factualHighlights}`,
      `Camera Movement: ${profile.bodyCamera}`,
      `Narration: "${bodyPart}"`,
      `Durasi: ${bodyDur} detik`,
      ``,
      `[5. PRODUCT DEMONSTRATION / ACTION (${tBodyEnd}-${tDemoEnd}s) - SCENE 3]`,
      `DEMONSTRATION / ACTION (${tBodyEnd}-${tDemoEnd}s):`,
      `Tujuan Scene: Memperlihatkan solusi fungsional dan fitur fisik produk secara konkret`,
      `Visual Direction: ${profile.demoVisual}`,
      `Camera Movement: ${profile.demoCamera}`,
      `Narration: "${demoPart}"`,
      `Durasi: ${demoDur} detik`,
      ``,
      `[6. BENEFIT / PAYOFF (${tDemoEnd}-${tCtaEnd}s) - SCENE 4]`,
      `Tujuan Scene: Menunjukkan hasil akhir kemudahan dan kepuasan rekaman video yang stabil dan lancar`,
      `Visual Direction: Steady lifestyle framing showcasing smooth, uninterrupted creator operation.`,
      `Camera Movement: Steady eye-level dolly shot with soft natural depth of field`,
      `Durasi: ${ctaDur} detik`,
      ``,
      `[7. CALL TO ACTION (${tDemoEnd}-${tCtaEnd}s) - SCENE 5]`,
      `CALL TO ACTION (${tDemoEnd}-${tCtaEnd}s):`,
      `Tujuan Scene: Arahan tindakan pembelian resmi yang transparan`,
      `Visual Direction: ${profile.ctaVisual}`,
      `Camera Movement: ${profile.ctaCamera}`,
      `Narration: "${candidate.cta_text}"`,
      `On-Screen Overlay: ${disclosure} (bottom-center placement, clear contrast)`,
      `Durasi: ${ctaDur} detik`,
      ``,
      `[8. VISUAL DIRECTION]`,
      `Visual Direction: Format Vertical 9:16 portrait video (1080x1920, 30fps). Photorealistic textures, modern aesthetic.`,
      ``,
      `[9. CAMERA MOVEMENT]`,
      `Fluid cinematic camera work, stable motion without warping or AI distortion, deliberate framing.`,
      ``,
      `[10. LIGHTING / ENVIRONMENT]`,
      `Dynamic studio key lighting balanced with natural ambient light, subtle soft reflections.`,
      ``,
      `[11. PRODUCT CONSISTENCY]`,
      `Pertahankan bentuk fisik, proporsi, branding/logo, dan mekanisme produk sesuai referensi asli tanpa deformasi.`,
      ``,
      `[12. PACING / TIMING]`,
      `Total durasi ~${duration} detik. Ritme cepat di awal, stabil pada demonstrasi, lugas pada penutup.`,
      ``,
      `[13. AUDIO / NARRATION (FULL SCRIPT)]`,
      `"${candidate.hook_line} ${bodyPart} ${demoPart} ${candidate.cta_text}"`,
      ``,
      `[14. DISCLOSURE & COMPLIANCE]`,
      `On-Screen Overlay: ${disclosure} (bottom-center placement, clear contrast)`,
      `Compliance Note: Factual affiliate curation grounded in ProductTruth without false ownership claims.`,
      ``,
      `STYLE & TECHNICAL DIRECTION:`,
      `Photorealistic textures, high clarity, dynamic studio lighting, crisp product details, modern lifestyle aesthetic.`,
      `Fluid cinematic camera work, stable 30fps motion without warping or artifacts.`,
      `Controlled depth of field maintaining sharp focus on ${product_name} throughout.`
    ];

    return lines.join("\n");
  }

  /**
   * Builds structured FlowShotItem array corresponding to the full prompt segments.
   */
  public static buildScenePlan(input: FullPromptInput): FlowShotItem[] {
    const { candidate, product_name, product_truth } = input;
    const angleCategory = candidate.quality_signals.angle_category || "problem_solution";
    const profile = this.resolveProfile(angleCategory);
    const duration = candidate.estimated_duration_sec || 24;

    const hookDur = Math.max(3, Math.round(duration * 0.2));
    const bodyDur = Math.max(4, Math.round(duration * 0.3));
    const demoDur = Math.max(4, Math.round(duration * 0.3));
    const ctaDur = Math.max(3, duration - hookDur - bodyDur - demoDur);

    const { bodyPart, demoPart } = this.splitScriptBody(candidate.script_text);
    const factualHighlights = this.extractFactualHighlights(product_truth);

    return [
      {
        shot_index: 1,
        segment_title: "Hook",
        duration_sec: hookDur,
        visual_prompt: `${profile.hookVisual} High-energy opening showcasing ${product_name}.`,
        camera_movement: profile.hookCamera,
        narration_text: candidate.hook_line
      },
      {
        shot_index: 2,
        segment_title: "Development & Context",
        duration_sec: bodyDur,
        visual_prompt: `${profile.bodyVisual}${factualHighlights}`,
        camera_movement: profile.bodyCamera,
        narration_text: bodyPart
      },
      {
        shot_index: 3,
        segment_title: "Demonstration & Action",
        duration_sec: demoDur,
        visual_prompt: `${profile.demoVisual} Practical in-use demonstration of ${product_name}.`,
        camera_movement: profile.demoCamera,
        narration_text: demoPart
      },
      {
        shot_index: 4,
        segment_title: "Call to Action (CTA)",
        duration_sec: ctaDur,
        visual_prompt: `${profile.ctaVisual} Final hero packshot of ${product_name}.`,
        camera_movement: profile.ctaCamera,
        narration_text: candidate.cta_text
      }
    ];
  }
}
