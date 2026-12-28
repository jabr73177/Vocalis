import { auth } from "@clerk/nextjs/server";
import { initTRPC, TRPCError } from "@trpc/server";
import { ZodError } from "zod";
import { cache } from "react";
import superjson from "superjson";
import {
  createGenerationRequestId,
  logGenerationStage,
} from "@/lib/generation-diagnostics";

export const createTRPCContext = cache(async () => {
  /**
   * @see: https://trpc.io/docs/server/context
   */
  return {};
});
// Avoid exporting the entire t-object
// since it's not very descriptive.
// For instance, the use of a t variable
// is common in i18n libraries.
const t = initTRPC.create({
  /**
   * @see https://trpc.io/docs/server/data-transformers
   */
  transformer: superjson,
});
// Base router and procedure helpers
export const createTRPCRouter = t.router;
export const createCallerFactory = t.createCallerFactory;
export const baseProcedure = t.procedure;

// Authenticated procedure - calls auth() only when needed
export const authProcedure = t.procedure.use(async ({ next }) => {
  const { userId } = await auth();

  if (!userId) {
    throw new TRPCError({ code: "UNAUTHORIZED" });
  }

  return next({
    ctx: { userId },
  });
});

// Organization procedure - requires userId and orgId
export const orgProcedure = t.procedure.use(async ({ next, path }) => {
  const isGenerationCreate = path === "generations.create";
  const requestId = isGenerationCreate
    ? createGenerationRequestId()
    : "";
  const requestReceivedAt = Date.now();

  if (isGenerationCreate) {
    logGenerationStage({
      requestId,
      stage: "request_received",
      status: "START",
      startedAt: requestReceivedAt,
    });
    logGenerationStage({
      requestId,
      stage: "request_received",
      status: "SUCCESS",
      startedAt: requestReceivedAt,
    });
  }

  const authenticationStartedAt = Date.now();

  if (isGenerationCreate) {
    logGenerationStage({
      requestId,
      stage: "authentication",
      status: "START",
      startedAt: authenticationStartedAt,
    });
  }

  let userId: string;
  let orgId: string;

  try {
    const authResult = await auth();

    if (!authResult.userId) {
      throw new TRPCError({ code: "UNAUTHORIZED" });
    }

    if (!authResult.orgId) {
      throw new TRPCError({
        code: "FORBIDDEN",
        message: "Organization required",
      });
    }

    userId = authResult.userId;
    orgId = authResult.orgId;
  } catch (error) {
    if (isGenerationCreate) {
      logGenerationStage({
        requestId,
        stage: "authentication",
        status: "FAILED",
        startedAt: authenticationStartedAt,
        error,
      });
    }
    throw error;
  }

  if (isGenerationCreate) {
    logGenerationStage({
      requestId,
      stage: "authentication",
      status: "SUCCESS",
      startedAt: authenticationStartedAt,
    });
  }

  const downstreamStartedAt = Date.now();
  try {
    return await next({
      ctx: {
        userId,
        orgId,
        generationRequestId: requestId,
        generationInputValidationStartedAt: isGenerationCreate
          ? downstreamStartedAt
          : undefined,
      },
    });
  } catch (error) {
    const isInputValidationFailure =
      error instanceof TRPCError &&
      error.code === "BAD_REQUEST" &&
      error.cause instanceof ZodError;

    if (isGenerationCreate && isInputValidationFailure) {
      logGenerationStage({
        requestId,
        stage: "input_validation",
        status: "FAILED",
        startedAt: downstreamStartedAt,
        error,
      });
    }
    throw error;
  }
});
