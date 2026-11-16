/**
 * The pane shell (A08a): the `Pane` the harness and the app mount, the shell components the other pane
 * packages compose (header, track, Now card, detection strip, facts, facts bar, layer, toast, tooltip,
 * state screens, the full-screen frame), the region wiring and the shared commands.
 */

export { Pane, LOAD_FAIL_MS, type PaneProps } from './Pane.js'
export { HIDE_TIP_EVENT, LEAVE_FULLSCREEN_EVENT } from './events.js'
export { PaneCommandsContext, usePane, type PaneCommands } from './context.js'
export { REGIONS, type PaneRegions, type RegionProps, type CampaignRegionProps, type LayerBodyProps, type MiniChatProps } from './regions.js'
export { HeaderDocked, HeaderFull, Stats } from './Header.js'
export { PlanTrack } from './PlanTrack.js'
export { NowCard, PathText } from './NowCard.js'
export { DetectStrip } from './DetectStrip.js'
export { Facts } from './Facts.js'
export { FactsBar } from './FactsBar.js'
export { StateScreen } from './StateScreen.js'
export { Layer } from './Layer.js'
export { Toast, TOAST_MS, type ToastHandle, type ToastProps, type ToastShow } from './Toast.js'
export { Tooltip, tipPosition, TIP_LEAVE_MS, type TooltipView, type TooltipProps } from './Tooltip.js'
export { Docked } from './Docked.js'
export { FullShell, FullLoading, useRightChat, type FullShellProps, type RightChatUi } from './FullShell.js'
export { Icon, Glyph, type IconName } from './Icon.js'
export { DATA_ACT, cardAct, initialPaneUi, openTarget, taskForNow, approvalFor, escapeStep, isTextField, inFlightDone, IN_FLIGHT_MS, type NowActId, type OpenResult, type EscapeStep, type EscapeWhere } from './actions.js'
export { useKeepFocus, useLeaveRescue, useInertSiblings } from './focus.js'
export { RepoSettingsContext, RepoSettingsLayer, SettingsGear, SettingsStateContext, SetupPresetLine, useRepoSettings, type RepoSettingsLayerProps, type RepoSettingsWiring } from './RepoSettings.js'
export {
  SETTINGS, SettingsController, applyPreset, baseOf, changedKeys, confirmQuestions, initialSettings, matchPreset, rebase, readOnlyReason, sameValues,
  settingsActions, setupPresetName, setupProfileOf, unavailableReason,
  type SettingsActions, type SettingsConfig, type SettingsKey, type SettingsPreset, type SettingsState, type SettingsValues,
} from './settings.js'
