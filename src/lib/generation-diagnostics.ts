import { randomUUID } from "node:crypto";

type DiagnosticStatus = "START" | "SUCCESS" | "FAILED";

type SafeErrorDetails = {
  name: string;
  message: string;
  code?: string | number;
  cause?: {
    name: string;
    message: string;
    code?: string | number;
  };
  causeCode?: string | number;
};

function readErrorField(
  value: unknown,
  field: string,
): string | number | undefined {
  if (!value || typeof value !== "object") return undefined;
  const fieldValue = (value as Record<string, unknown>)[field];
  return typeof fieldValue === "string" || typeof fieldValue === "number"
    ? fieldValue
    : undefined;
}

function errorMessage(value: unknown): string {
  if (value instanceof Error) return value.message;
  const message =
    readErrorField(value, "message") ?? readErrorField(value, "detail");
  if (message !== undefined) return String(message);
  return typeof value === "string" ? value : "Unknown error";
}

function sanitizeMessage(message: string, redactValues: string[]): string {
  let safeMessage = message;

  for (const value of redactValues) {
    if (value) safeMessage = safeMessage.split(value).join("[REDACTED]");
  }

  return safeMessage
    .replace(/https?:\/\/[^\s"'<>]+/gi, "[REDACTED_URL]")
    .replace(
      /(api[-_ ]?key|token|secret|password|authorization|database_url|connectionstring)\s*[:=]\s*[^,\s;]+/gi,
      "$1=[REDACTED]",
    )
    .slice(0, 1000);
}

function safeErrorDetails(
  value: unknown,
  redactValues: string[],
): SafeErrorDetails {
  const cause =
    value instanceof Error
      ? value.cause
      : value && typeof value === "object"
        ? (value as Record<string, unknown>).cause
        : undefined;
  const causeCode = readErrorField(cause, "code");
  const details: SafeErrorDetails = {
    name: readErrorField(value, "name")?.toString() ?? "Error",
    message: sanitizeMessage(errorMessage(value), redactValues),
  };
  const code = readErrorField(value, "code");

  if (code !== undefined) details.code = code;
  if (cause !== undefined && cause !== null) {
    details.cause = {
      name: readErrorField(cause, "name")?.toString() ?? "Error",
      message: sanitizeMessage(errorMessage(cause), redactValues),
      ...(causeCode !== undefined ? { code: causeCode } : {}),
    };
  }
  if (causeCode !== undefined) details.causeCode = causeCode;

  return details;
}

export function createGenerationRequestId(): string {
  return randomUUID();
}

export function logGenerationStage({
  requestId,
  stage,
  status,
  startedAt,
  error,
  details,
  redactValues = [],
}: {
  requestId: string;
  stage: string;
  status: DiagnosticStatus;
  startedAt: number;
  error?: unknown;
  details?: Record<string, string | number | boolean | null>;
  redactValues?: string[];
}): void {
  const diagnostic = {
    event: "generation.diagnostic",
    requestId,
    stage,
    status,
    durationMs: Date.now() - startedAt,
    ...(details ?? {}),
    ...(status === "FAILED"
      ? { error: safeErrorDetails(error, redactValues) }
      : {}),
  };

  if (status === "FAILED") {
    console.error(JSON.stringify(diagnostic));
  } else {
    console.info(JSON.stringify(diagnostic));
  }
}
