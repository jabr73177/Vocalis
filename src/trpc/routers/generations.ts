import { z } from "zod";
import { TRPCError } from "@trpc/server";
import { generateAudio } from "@/lib/chatterbox-client";
import { prisma } from "@/lib/db";
import { uploadAudio } from "@/lib/r2";
import { logGenerationStage } from "@/lib/generation-diagnostics";
import { TEXT_MAX_LENGTH } from "@/features/text-to-speech/data/constants";
import { createTRPCRouter, orgProcedure } from "../init";

export const generationsRouter = createTRPCRouter({
  getById: orgProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      const generation = await prisma.generation.findUnique({
        where: { id: input.id, orgId: ctx.orgId },
        omit: {
          orgId: true,
          r2ObjectKey: true,
        },
      });

      if (!generation) {
        throw new TRPCError({ code: "NOT_FOUND" });
      }

      return {
        ...generation,
        audioUrl: `/api/audio/${generation.id}`,
      };
    }),

  getAll: orgProcedure.query(async ({ ctx }) => {
    const generations = await prisma.generation.findMany({
      where: { orgId: ctx.orgId },
      orderBy: { createdAt: "desc" },
      omit: {
        orgId: true,
        r2ObjectKey: true,
      },
    });

    return generations;
  }),

  create: orgProcedure
    .input(
      z.object({
        text: z.string().min(1).max(TEXT_MAX_LENGTH),
        voiceId: z.string().min(1),
        temperature: z.number().min(0).max(2).default(0.8),
        topP: z.number().min(0).max(1).default(0.95),
        topK: z.number().min(1).max(10000).default(1000),
        repetitionPenalty: z.number().min(1).max(2).default(1.2),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const requestId = ctx.generationRequestId;
      const validationStartedAt =
        ctx.generationInputValidationStartedAt ?? Date.now();

      logGenerationStage({
        requestId,
        stage: "input_validation",
        status: "START",
        startedAt: validationStartedAt,
      });

      logGenerationStage({
        requestId,
        stage: "input_validation",
        status: "SUCCESS",
        startedAt: validationStartedAt,
      });

      const voiceLookupStartedAt = Date.now();
      logGenerationStage({
        requestId,
        stage: "database_voice_lookup",
        status: "START",
        startedAt: voiceLookupStartedAt,
      });

      let voice;
      try {
        voice = await prisma.voice.findUnique({
          where: {
            id: input.voiceId,
            OR: [{ variant: "SYSTEM" }, { variant: "CUSTOM", orgId: ctx.orgId }],
          },
          select: {
            id: true,
            name: true,
            r2ObjectKey: true,
          },
        });
      } catch (error) {
        logGenerationStage({
          requestId,
          stage: "database_voice_lookup",
          status: "FAILED",
          startedAt: voiceLookupStartedAt,
          error,
        });
        throw error;
      }

      logGenerationStage({
        requestId,
        stage: "database_voice_lookup",
        status: "SUCCESS",
        startedAt: voiceLookupStartedAt,
      });

      const voiceReadinessStartedAt = Date.now();
      logGenerationStage({
        requestId,
        stage: "voice_readiness",
        status: "START",
        startedAt: voiceReadinessStartedAt,
      });

      if (!voice) {
        logGenerationStage({
          requestId,
          stage: "voice_readiness",
          status: "FAILED",
          startedAt: voiceReadinessStartedAt,
          error: new Error("Voice not found"),
        });
        throw new TRPCError({
          code: "NOT_FOUND",
          message: "Voice not found",
        });
      }

      if (!voice.r2ObjectKey) {
        logGenerationStage({
          requestId,
          stage: "voice_readiness",
          status: "FAILED",
          startedAt: voiceReadinessStartedAt,
          error: new Error("Voice audio not available"),
        });
        throw new TRPCError({
          code: "PRECONDITION_FAILED",
          message: "Voice audio not available",
        });
      }

      logGenerationStage({
        requestId,
        stage: "voice_readiness",
        status: "SUCCESS",
        startedAt: voiceReadinessStartedAt,
      });

      const { data, error } = await generateAudio({
        requestId,
        body: {
          prompt: input.text,
          voice_key: voice.r2ObjectKey,
          temperature: input.temperature,
          top_p: input.topP,
          top_k: input.topK,
          repetition_penalty: input.repetitionPenalty,
          norm_loudness: true,
        },
        redactValues: [input.text, voice.r2ObjectKey],
      });

      const audioValidationStartedAt = Date.now();
      logGenerationStage({
        requestId,
        stage: "audio_response_validation",
        status: "START",
        startedAt: audioValidationStartedAt,
      });

      if (error) {
        logGenerationStage({
          requestId,
          stage: "audio_response_validation",
          status: "FAILED",
          startedAt: audioValidationStartedAt,
          error,
          redactValues: [input.text, voice.r2ObjectKey],
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to generate audio",
        });
      }

      if (!(data instanceof ArrayBuffer)) {
        logGenerationStage({
          requestId,
          stage: "audio_response_validation",
          status: "FAILED",
          startedAt: audioValidationStartedAt,
          error: new Error("Modal response was not an ArrayBuffer"),
          redactValues: [input.text, voice.r2ObjectKey],
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Invalid audio response",
        });
      }

      const wavBytes = new Uint8Array(data);
      const hasRiffWaveHeader =
        wavBytes.length >= 12 &&
        wavBytes[0] === 0x52 &&
        wavBytes[1] === 0x49 &&
        wavBytes[2] === 0x46 &&
        wavBytes[3] === 0x46 &&
        wavBytes[8] === 0x57 &&
        wavBytes[9] === 0x41 &&
        wavBytes[10] === 0x56 &&
        wavBytes[11] === 0x45;

      let buffer: Buffer;
      try {
        buffer = Buffer.from(data);
      } catch (error) {
        logGenerationStage({
          requestId,
          stage: "audio_response_validation",
          status: "FAILED",
          startedAt: audioValidationStartedAt,
          error,
          redactValues: [input.text, voice.r2ObjectKey],
        });
        throw error;
      }

      logGenerationStage({
        requestId,
        stage: "audio_response_validation",
        status: "SUCCESS",
        startedAt: audioValidationStartedAt,
        details: {
          responseByteLength: data.byteLength,
          emptyResponse: data.byteLength === 0,
          hasRiffWaveHeader,
        },
      });

      let generationId: string | null = null;
      let r2ObjectKey: string | null = null;

      try {
        const generationCreateStartedAt = Date.now();
        logGenerationStage({
          requestId,
          stage: "database_generation_create",
          status: "START",
          startedAt: generationCreateStartedAt,
        });

        let generation;
        try {
          generation = await prisma.generation.create({
            data: {
              orgId: ctx.orgId,
              text: input.text,
              voiceName: voice.name,
              voiceId: voice.id,
              temperature: input.temperature,
              topP: input.topP,
              topK: input.topK,
              repetitionPenalty: input.repetitionPenalty,
            },
            select: {
              id: true,
            },
          });
        } catch (error) {
          logGenerationStage({
            requestId,
            stage: "database_generation_create",
            status: "FAILED",
            startedAt: generationCreateStartedAt,
            error,
            redactValues: [input.text],
          });
          throw error;
        }

        logGenerationStage({
          requestId,
          stage: "database_generation_create",
          status: "SUCCESS",
          startedAt: generationCreateStartedAt,
        });

        generationId = generation.id;
        r2ObjectKey = `generations/orgs/${ctx.orgId}/${generation.id}`;

        const uploadStartedAt = Date.now();
        logGenerationStage({
          requestId,
          stage: "r2_upload",
          status: "START",
          startedAt: uploadStartedAt,
        });

        try {
          await uploadAudio({ buffer, key: r2ObjectKey });
        } catch (error) {
          logGenerationStage({
            requestId,
            stage: "r2_upload",
            status: "FAILED",
            startedAt: uploadStartedAt,
            error,
          });
          throw error;
        }

        logGenerationStage({
          requestId,
          stage: "r2_upload",
          status: "SUCCESS",
          startedAt: uploadStartedAt,
        });

        const generationUpdateStartedAt = Date.now();
        logGenerationStage({
          requestId,
          stage: "database_generation_update",
          status: "START",
          startedAt: generationUpdateStartedAt,
        });

        try {
          await prisma.generation.update({
            where: {
              id: generation.id,
            },
            data: {
              r2ObjectKey,
            },
          });
        } catch (error) {
          logGenerationStage({
            requestId,
            stage: "database_generation_update",
            status: "FAILED",
            startedAt: generationUpdateStartedAt,
            error,
          });
          throw error;
        }

        logGenerationStage({
          requestId,
          stage: "database_generation_update",
          status: "SUCCESS",
          startedAt: generationUpdateStartedAt,
        });
      } catch {
        if (generationId) {
          const cleanupStartedAt = Date.now();
          logGenerationStage({
            requestId,
            stage: "cleanup_database_generation_delete",
            status: "START",
            startedAt: cleanupStartedAt,
          });

          try {
            await prisma.generation.delete({
              where: {
                id: generationId,
              },
            });
            logGenerationStage({
              requestId,
              stage: "cleanup_database_generation_delete",
              status: "SUCCESS",
              startedAt: cleanupStartedAt,
            });
          } catch (cleanupError) {
            logGenerationStage({
              requestId,
              stage: "cleanup_database_generation_delete",
              status: "FAILED",
              startedAt: cleanupStartedAt,
              error: cleanupError,
            });
          }
        }

        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to store generated audio",
        });
      }

      if (!generationId || !r2ObjectKey) {
        const storageInvariantStartedAt = Date.now();
        logGenerationStage({
          requestId,
          stage: "generation_storage_result",
          status: "START",
          startedAt: storageInvariantStartedAt,
        });
        const error = new Error("Generation storage result was incomplete");
        logGenerationStage({
          requestId,
          stage: "generation_storage_result",
          status: "FAILED",
          startedAt: storageInvariantStartedAt,
          error,
        });
        throw new TRPCError({
          code: "INTERNAL_SERVER_ERROR",
          message: "Failed to store generated audio",
        });
      }

      const finalResponseStartedAt = Date.now();
      logGenerationStage({
        requestId,
        stage: "final_response",
        status: "START",
        startedAt: finalResponseStartedAt,
      });
      const result = { id: generationId };
      logGenerationStage({
        requestId,
        stage: "final_response",
        status: "SUCCESS",
        startedAt: finalResponseStartedAt,
      });

      return result;
    }),
});
