/**
 * Dev-only scripted scenarios for the AIDLC pane (MASTER-PLAN C.4): the mockup's scripts and run model,
 * their mapping to the contract, the fake `PaneSource` with its actions stub, the mini chat fixture, the
 * URL parameters and the network allowlist. Loaded only by the stand-alone harness (`dev/`) and by the
 * in-app dev bundle; the product bundle must not contain it (A20's build test).
 */

export { CHAT_COPY, CHAT_WINDOW, chatView, sessionChatView } from './chat-fixture.js'
export { cloneValues, configBlock, designSignoff, DEV_MORE, DEV_PROFILE_GATES, DEV_STRICT_NEW_REPO, devConfigValues, devPresetQuestions, devPresetValues, devRepoConfig, isDevConfigName, newRepoValues } from './config.js'
export type { DevConfigName } from './config.js'
export type { ChatFixtureOptions, MiniChatItem, MiniChatOrb, MiniChatStatus, MiniChatView } from './chat-fixture.js'
export { DEFAULT_OPTIONS, DEMO_LINGER, fmtClock, lastStamp, mulberry, newRun, SIM, stamp, START } from './mock.js'
export type { MockRun, Options } from './mock.js'
export { checkRequest } from './network.js'
export type { NetworkMode, NetworkOptions, NetworkVerdict } from './network.js'
export { ENDURANCE_LIMITS, formatParams, PARAM_LIMITS, parseParams } from './params.js'
export type { DevParams } from './params.js'
export { isScenario, LIVE_SCENARIOS, Player, SCENARIOS } from './player.js'
export type { ScenarioName, StepOutcome } from './player.js'
export { advanceCampaign, buildCampaign, campNow, ENDURANCE_TICK_S, enduranceTick, generalScript, MODULES, requestChangesSteps, translationScript } from './scripts.js'
export type { EnduranceTail, Script, Step, StepResult } from './scripts.js'
export { FOCUS_CHAT_EVENT, LEAVE_FULLSCREEN_EVENT } from './props.js'
export type { DevChatHost, DevPaneProps } from './props.js'
export { share } from './share.js'
export { chipState, convoView, HOST_FULL_UNDER_PX, leavesFullscreen } from './shell.js'
export type { ConvoItem, ConvoView } from './shell.js'
export { ACTIVITY_THROTTLE_MS, browserTimers, CONFIG_LOAD_MS, CONFIG_SAVE_MS, createDevActions, DevSource, PLAN_OVERVIEW, SECOND_SESSION, setupPreview } from './source.js'
export type { DevActionHooks, DevFrame, DevReplay, DevSourceOptions, DevStats, Timers } from './source.js'
export { DEV_INDEX_TIER_LABEL, DEV_SESSION_ID, etaMinutes, historySegs, iso, nowCard, stepStates, tagOf, toSnapshot, toTask, toTree, uncountedFold } from './to-contract.js'
export type { ContractOptions, Modes } from './to-contract.js'
