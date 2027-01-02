export class InvalidValueError extends Error {
  override name = "ValueError";
}

export class SystemFailureError extends Error {
  override name = "OSError";
}

export function isSystemFailure(error: unknown): boolean {
  return (
    error instanceof SystemFailureError ||
    (error instanceof Error && "errno" in error && typeof error.errno === "number")
  );
}

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function networkFailureText(error: unknown): string {
  const failure = error as { message: string; cause?: { message?: string } };
  return failure.cause?.message ?? failure.message;
}
