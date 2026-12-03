import { spawn } from 'node:child_process'
import { basename } from 'node:path'
import { describe, expect, it } from 'vitest'
import { assertNoBrowserControl, BrowserControlRefusedError, isExcludedDriverTool, processName } from '../src/browser-guard.ts'

const names: Record<number, string> = { 1: 'chrome.exe', 2: 'notepad.exe', 3: 'msedgewebview2.exe', 4: '/Applications/Safari.app/Contents/MacOS/Safari' }
const lookup = async (pid: number) => names[pid]
const check = (name: string, args: unknown) => assertNoBrowserControl(name, args, lookup)

describe('computer-use browser guard', () => {
  it('names the tools that drive browsers, download software, or replay unseen calls', () => {
    expect(['browser_navigate', 'browser_prepare', 'get_browser_state', 'page', 'install_ffmpeg', 'replay_trajectory'].every(isExcludedDriverTool)).toBe(true)
    expect(['click', 'launch_app', 'list_windows', 'type_text'].some(isExcludedDriverTool)).toBe(false)
  })

  it.each([
    ['launch_app', { urls: ['https://www.google.com'] }],
    ['launch_app', { urls: ['www.bing.com'] }],
    ['launch_app', { name: 'Google Chrome' }],
    ['launch_app', { aumid: 'MSEdge' }],
    ['launch_app', { bundle_id: 'com.apple.Safari' }],
    ['launch_app', { path: 'C:\\Program Files\\Mozilla Firefox\\firefox.exe' }],
    ['launch_app', { launch_path: '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --new-window' }],
    ['launch_app', { name: 'msedge' }],
    ['launch_app', { path: 'C:\\Windows\\explorer.exe', additional_arguments: ['https://duckduckgo.com'] }],
    ['launch_app', { path: 'cmd.exe', additional_arguments: ['/c start microsoft-edge:https://bing.com'] }],
    ['click', { pid: 1, window_id: 2 }],
    ['get_window_state', { pid: 4, window_id: 2 }],
    ['type_text', { target: { kind: 'window', pid: 1, window_id: 2 }, text: 'search' }],
    ['browser_navigate', { url: 'https://example.com' }],
  ])('refuses %s %j', async (name, args) => {
    await expect(check(name, args)).rejects.toThrow(BrowserControlRefusedError)
  })

  it.each([
    ['launch_app', { name: 'Notepad' }],
    ['launch_app', { path: 'C:\\Users\\opera\\tools\\editor.exe', additional_arguments: ['notes.txt'] }],
    ['click', { pid: 2, window_id: 2 }],
    ['click', { pid: 3, window_id: 2 }],
    ['click', { pid: 99, window_id: 2 }],
    ['click', { target: { kind: 'desktop', display_id: 'primary' }, x: 1, y: 1 }],
    ['kill_app', { pid: 1 }],
    ['list_apps', {}],
    ['list_apps', null],
  ])('allows %s %j', async (name, args) => {
    await expect(check(name, args)).resolves.toBeUndefined()
  })

  it('reads real process names', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'])
    try {
      expect(basename(await processName(child.pid!) ?? '').toLowerCase()).toContain('node')
    } finally {
      child.kill()
    }
    expect(await processName(2 ** 22 + 1)).toBeUndefined()
  })
})
