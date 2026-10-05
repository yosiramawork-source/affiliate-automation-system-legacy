import type { SpecConflict } from "../types.js";
import type { RawExtractedFact } from "./fact-extractor.js";

export interface ConflictDetectionResult {
  conflicts: SpecConflict[];
  resolvedFacts: Map<string, { value: string | number | boolean; sources: any[]; note?: string }>;
}

export class ConflictDetector {
  /**
   * Analyzes extracted facts from multiple sources.
   * Resolves non-material variations gracefully and flags fatal material discrepancies.
   */
  public detectAndResolve(rawFacts: RawExtractedFact[]): ConflictDetectionResult {
    const grouped = new Map<string, RawExtractedFact[]>();

    for (const f of rawFacts) {
      const key = f.attribute_name;
      const list = grouped.get(key) || [];
      list.push(f);
      grouped.set(key, list);
    }

    const conflicts: SpecConflict[] = [];
    const resolvedFacts = new Map<string, { value: string | number | boolean; sources: any[]; note?: string }>();

    for (const [attrName, facts] of grouped.entries()) {
      if (facts.length === 1) {
        resolvedFacts.set(attrName, {
          value: facts[0].value,
          sources: [facts[0].source]
        });
        continue;
      }

      // Check if values differ
      const uniqueValues = new Map<string, RawExtractedFact>();
      for (const f of facts) {
        const normVal = String(f.value).trim().toLowerCase();
        if (!uniqueValues.has(normVal)) {
          uniqueValues.set(normVal, f);
        }
      }

      if (uniqueValues.size === 1) {
        // Full consensus across all sources
        resolvedFacts.set(attrName, {
          value: facts[0].value,
          sources: facts.map((x) => x.source)
        });
        continue;
      }

      // Values differ - evaluate if material
      const conflictItems = Array.from(uniqueValues.values()).map((f) => ({
        source_name: f.source.source_name,
        tier: f.source.tier,
        value: f.value
      }));

      // Sort by tier ascending (Tier 1 is most authoritative)
      conflictItems.sort((a, b) => (a.tier || 6) - (b.tier || 6));

      const isMaterial = this.checkIsMaterialConflict(attrName, conflictItems.map((c) => String(c.value)));

      if (!isMaterial) {
        // Marketing-first: Non-material variation (e.g. 146.5cm vs 146cm, or 397g vs 400g).
        // Pick the most authoritative tier's value and record resolution note.
        const bestItem = conflictItems[0];
        const resNote = `Variasi minor terdeteksi (${conflictItems.map((c) => c.value).join(" vs ")}). Menggunakan nilai dari ${bestItem.source_name}.`;

        conflicts.push({
          attribute_name: attrName,
          conflicting_values: conflictItems,
          is_material: false,
          resolution_note: resNote
        });

        resolvedFacts.set(attrName, {
          value: bestItem.value,
          sources: facts.map((x) => x.source),
          note: resNote
        });
      } else {
        // Material conflict! E.g. Bluetooth remote included vs not, or fundamentally different model.
        conflicts.push({
          attribute_name: attrName,
          conflicting_values: conflictItems,
          is_material: true,
          resolution_note: `Konflik material tidak terselesaikan: ${conflictItems.map((c) => `${c.source_name}: ${c.value}`).join(", ")}`
        });

        // Still allow best available source for reference, but flagged
        const bestItem = conflictItems[0];
        resolvedFacts.set(attrName, {
          value: bestItem.value,
          sources: facts.map((x) => x.source),
          note: "Flagged with material conflict"
        });
      }
    }

    return {
      conflicts,
      resolvedFacts
    };
  }

  private checkIsMaterialConflict(attrName: string, values: string[]): boolean {
    const attr = attrName.toLowerCase();

    // Check numeric dimension variations
    if (attr.includes("tinggi") || attr.includes("panjang") || attr.includes("bobot") || attr.includes("berat")) {
      const numbers = values
        .map((v) => {
          const m = v.match(/\d+(?:\.\d+)?/);
          return m ? parseFloat(m[0]) : null;
        })
        .filter((n): n is number => n !== null);

      if (numbers.length >= 2) {
        const min = Math.min(...numbers);
        const max = Math.max(...numbers);
        const percentDiff = (max - min) / min;
        // If difference is under 15% (e.g. 146cm vs 146.5cm, or 397g vs 400g), it is non-material
        return percentDiff > 0.15;
      }
    }

    // Binary / presence feature check (e.g. Yes vs No, Termasuk vs Tidak)
    const hasYes = values.some((v) => /ya|yes|termasuk|ada|include/i.test(v));
    const hasNo = values.some((v) => /tidak|no|exclude|tanpa/i.test(v));
    if (hasYes && hasNo) {
      return true;
    }

    return false;
  }
}
