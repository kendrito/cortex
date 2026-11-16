/**
 * Pane motion (MASTER-PLAN C.1 motion rows, A08a): the pure rules, the shared clocks, the layout engine
 * and its React bindings, the fit passes, map node glides and the handoff pulse.
 */

export * from './rules.js'
export { FrameClock, SecondClock, armWake, browserFrameHost, browserTimerHost, type FrameHost, type TimerHost } from './clock.js'
export { MotionEngine, ROOTS, EXCLUDE, FOLDING, type BoxMeasure, type EngineOptions, type LayoutSnapshot, type MotionItem } from './engine.js'
export { FrameGate, frameStartAt, reactActEnvironment, type GateMode, type GateTrace, type GateTraceEvent, type GateTraceKind } from './gate.js'
export { MotionContext, MotionColumn, HeightBlock, Swap, useMotion, usePresence, useFresh, useFrameState, useFrameRender, type PresenceEntry, type FrameSetter } from './react.js'
export { fitNames, fitRight, nameFits, planRightColumn, SHORT, type RightColumnInput, type RightColumnPlan, type FitRightState } from './fit.js'
export { updateFade } from './fades.js'
export { placeAt, enterNode, glideNode, type EnterOptions } from './glide.js'
export { runPulse, type PulseHost } from './pulse.js'
