export type {
  Action,
  Decision,
  Message,
  ModelMeta,
  ModelPort,
  ModelRequest,
  ModelResponse,
  Sampling,
  StopReason,
} from './model.ts';
// The Model sees tools in the shape the tools module declares them; the port
// re-exports the type so consumers of the agent surface need no second import.
export type { ToolDeclaration } from '../tools/index.ts';
export { AGENT_PROFILE, AGENT_PROFILE_VERSION, NOT_RESENT, renderObservation } from './profile.ts';
export { nextMessages, startMessages } from './conversation.ts';
export type { Observation } from './conversation.ts';
export { classifyResponse } from './decision.ts';
export type { ResponsePlan } from './decision.ts';
export { loadPolicyModel } from './policy.ts';
export type { PolicyContext } from './policy.ts';
export { tapeModel } from './tape-model.ts';
export type { TapeBlobReader } from './tape-model.ts';
export { runExternalAgent } from './driver-external.ts';
export type { ExternalDriverDeps, ExternalRunResult } from './driver-external.ts';
export { runSample } from './run.ts';
export type { RunSampleOptions, SampleResult } from './run.ts';
// The Tape's own kinds, re-exported so a Sample's caller imports one surface.
export type { Outcome, SampleKind } from '../tape/index.ts';
// The channel to an external Agent's SDK and the protocol it carries (contracts section 24.3).
export { EventChannel } from './channel.ts';
export type { ChannelOptions, Connection, IncomingLine } from './channel.ts';
export { ack, parseAgentMessage, permit, proceed, refuse, toolResult, unknownTool, welcome } from './protocol.ts';
export type {
  AgentMessage,
  DoneMessage,
  FailedMessage,
  HelloMessage,
  ModelErrorMessage,
  ModelError,
  ModelRequestMessage,
  ModelResponseMessage,
  ModelRetryMessage,
  NoteMessage,
  ToolEndMessage,
  ToolStartMessage,
  WelcomeMessage,
} from './protocol.ts';
