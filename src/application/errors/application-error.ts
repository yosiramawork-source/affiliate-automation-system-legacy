export interface ApplicationErrorOptions {
  code: string;
  message: string;
  statusCode: number;
}

/**
 * Represents a safe, expected error whose public details may be returned to a client.
 */
export class ApplicationError extends Error {
  readonly code: string;
  readonly statusCode: number;

  constructor({ code, message, statusCode }: ApplicationErrorOptions) {
    super(message);
    this.name = "ApplicationError";
    this.code = code;
    this.statusCode = statusCode;
  }
}
