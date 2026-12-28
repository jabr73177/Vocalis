import createClient from "openapi-fetch";
import type { paths } from "../types/chatterbox-api";
import { env } from "./env";
import { logGenerationStage } from "./generation-diagnostics";

const chatterbox = createClient<paths>({
  baseUrl: env.CHATTERBOX_API_URL,
  headers: {
    "x-api-key": env.CHATTERBOX_API_KEY,
  },
});

type GenerateAudioOptions = {
  requestId: string;
  body: paths["/generate"]["post"]["requestBody"]["content"]["application/json"];
  redactValues?: string[];
};

export async function generateAudio({
  requestId,
  body,
  redactValues = [],
}: GenerateAudioOptions) {
  const requestStartedAt = Date.now();

  logGenerationStage({
    requestId,
    stage: "modal_request",
    status: "START",
    startedAt: requestStartedAt,
  });

  try {
    const result = await chatterbox.POST("/generate", {
      body,
      parseAs: "arrayBuffer",
    });
    const responseReceivedAt = Date.now();
    const response = result.response;
    const data = result.data;
    const responseBody =
      data instanceof ArrayBuffer
        ? data
        : result.error instanceof ArrayBuffer
          ? result.error
          : undefined;
    const audioBytes = responseBody ? new Uint8Array(responseBody) : undefined;
    const hasRiffWaveHeader =
      audioBytes !== undefined &&
      audioBytes.length >= 12 &&
      audioBytes[0] === 0x52 &&
      audioBytes[1] === 0x49 &&
      audioBytes[2] === 0x46 &&
      audioBytes[3] === 0x46 &&
      audioBytes[8] === 0x57 &&
      audioBytes[9] === 0x41 &&
      audioBytes[10] === 0x56 &&
      audioBytes[11] === 0x45;
    const responseDetails = {
      httpStatus: response.status,
      contentType: response.headers.get("content-type"),
      responseDurationMs: responseReceivedAt - requestStartedAt,
      responseByteLength: responseBody ? responseBody.byteLength : null,
      emptyResponse: responseBody ? responseBody.byteLength === 0 : null,
      hasRiffWaveHeader: responseBody ? hasRiffWaveHeader : null,
    };

    logGenerationStage({
      requestId,
      stage: "modal_response_received",
      status: "START",
      startedAt: responseReceivedAt,
    });
    logGenerationStage({
      requestId,
      stage: "modal_response_received",
      status: "SUCCESS",
      startedAt: responseReceivedAt,
      details: responseDetails,
    });
    logGenerationStage({
      requestId,
      stage: "modal_request",
      status: "SUCCESS",
      startedAt: requestStartedAt,
      details: responseDetails,
    });

    return result;
  } catch (error) {
    logGenerationStage({
      requestId,
      stage: "modal_request",
      status: "FAILED",
      startedAt: requestStartedAt,
      error,
      redactValues,
    });
    throw error;
  }
}
