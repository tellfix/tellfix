import { parentPort } from "node:worker_threads";

import type { Region } from "@tellfix/shared";

import { type CropLimits, cropRegionSync } from "./crop-core.ts";

export interface CropWorkerRequest {
  id: number;
  image: Uint8Array;
  region: Region;
  viewportWidth: number;
  limits: CropLimits;
}

export type CropWorkerResponse =
  | { id: number; ok: true; result: Uint8Array | null }
  | { id: number; ok: false; error: string };

if (parentPort) {
  const port = parentPort;
  port.on("message", (msg: CropWorkerRequest) => {
    try {
      const result = cropRegionSync(msg.image, msg.region, msg.viewportWidth, msg.limits);
      const response: CropWorkerResponse = { id: msg.id, ok: true, result };
      if (
        result &&
        result.byteOffset === 0 &&
        result.byteLength === result.buffer.byteLength &&
        result.buffer instanceof ArrayBuffer
      ) {
        port.postMessage(response, [result.buffer]);
      } else {
        port.postMessage(response);
      }
    } catch (err) {
      const response: CropWorkerResponse = {
        id: msg.id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
      port.postMessage(response);
    }
  });
}
