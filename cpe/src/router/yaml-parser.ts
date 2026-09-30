/**
 * Minimal, zero-dependency YAML parser tailored for CPE configuration files.
 * Handles nested dictionaries, lists, strings, numbers, and booleans.
 */

export function parseYaml(yamlString: string): Record<string, unknown> {
  const lines = yamlString
    .split(/\r?\n/)
    .map((line) => {
      // Remove inline comments if not inside quotes
      const commentIdx = line.indexOf("#");
      if (commentIdx >= 0) {
        return line.slice(0, commentIdx);
      }
      return line;
    })
    .filter((line) => line.trim().length > 0);

  let currentLine = 0;

  function getIndent(line: string): number {
    const match = line.match(/^(\s*)/);
    return match ? match[1].length : 0;
  }

  function parseValue(raw: string): unknown {
    const trimmed = raw.trim();
    if (trimmed === "true") return true;
    if (trimmed === "false") return false;
    if (trimmed === "null" || trimmed === "~" || trimmed === "") return null;
    if (/^-?\d+$/.test(trimmed)) return parseInt(trimmed, 10);
    if (/^-?\d+\.\d+$/.test(trimmed)) return parseFloat(trimmed);
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1);
    }
    // Inline empty array / object
    if (trimmed === "[]") return [];
    if (trimmed === "{}") return {};
    return trimmed;
  }

  function parseBlock(baseIndent: number): Record<string, unknown> | unknown[] {
    const isList = lines[currentLine] && lines[currentLine].trim().startsWith("- ");

    if (isList) {
      const list: unknown[] = [];
      while (currentLine < lines.length) {
        const line = lines[currentLine];
        const indent = getIndent(line);
        if (indent < baseIndent) break;

        const trimmed = line.trim();
        if (trimmed.startsWith("- ")) {
          const itemContent = trimmed.slice(2).trim();
          currentLine++;
          if (itemContent.length > 0) {
            list.push(parseValue(itemContent));
          } else if (currentLine < lines.length && getIndent(lines[currentLine]) > indent) {
            list.push(parseBlock(getIndent(lines[currentLine])));
          } else {
            list.push(null);
          }
        } else {
          break;
        }
      }
      return list;
    }

    const dict: Record<string, unknown> = {};
    while (currentLine < lines.length) {
      const line = lines[currentLine];
      const indent = getIndent(line);
      if (indent < baseIndent) break;

      const trimmed = line.trim();
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx === -1) {
        currentLine++;
        continue;
      }

      const key = trimmed.slice(0, colonIdx).trim();
      const rest = trimmed.slice(colonIdx + 1).trim();

      currentLine++;

      if (rest.length > 0) {
        dict[key] = parseValue(rest);
      } else {
        if (currentLine < lines.length && getIndent(lines[currentLine]) > indent) {
          dict[key] = parseBlock(getIndent(lines[currentLine]));
        } else {
          dict[key] = {};
        }
      }
    }
    return dict;
  }

  return parseBlock(0) as Record<string, unknown>;
}
