interface ErrorWithCode {
  code?: unknown;
}

/**
 * Keeps runtime logs useful without serializing stack traces, messages, or credentials.
 */
export function safeErrorMetadata(error: unknown): Record<string, string> {
  const metadata: Record<string, string> = {
    error_name: error instanceof Error ? error.name : "UnknownError"
  };

  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as ErrorWithCode).code;
    if (typeof code === "string") {
      metadata.error_code = code;
    }
  }

  return metadata;
}
