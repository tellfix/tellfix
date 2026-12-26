// @tellfix/server - the receiving end of the wire format. See README.md for
// the format itself.
export {
  DEFAULT_INGEST_LIMITS,
  detectRasterImageMime,
  maxIngestBodyBytes,
  parseIngest,
  type IngestFiles,
  type IngestLimits,
  type IngestRejection,
  type IngestResult,
  type ParsedAttachment,
  type RasterImageMime,
} from "./ingest.ts";
export {
  APP_LIMITS,
  appInfoSchema,
  deviceInfoSchema,
  sdkInfoSchema,
  feedbackSchema,
  metadataSchema,
  METADATA_LIMITS,
  regionSchema,
  componentSchema,
  COMPONENT_LIMITS,
  REPORT_FIELD_LIMITS,
  TRAIL_LIMITS,
  consoleEntrySchema,
  requestEntrySchema,
  reportFieldSchema,
  SLOW_INTERACTION_LIMITS,
  slowInteractionSchema,
} from "./schema.ts";
export {
  APP_EVENT_LIMITS,
  appEventLogSchema,
  appEventSchema,
  crashSchema,
  crashSummary,
  STACK_HEAD,
} from "./app-events.ts";
