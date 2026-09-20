import { fileURLToPath } from "node:url";

export function resolveMigrationDirectory(moduleUrl: string = import.meta.url): string {
  return fileURLToPath(new URL("../../../database/migrations/", moduleUrl));
}
