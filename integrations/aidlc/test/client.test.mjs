/**
 * Drives the composer chip in a DOM: the consent flow must honour Cancel even while the
 * dry-run request is still in flight. React and jsdom come from the Cortex workspace the
 * integration is built in; the test is skipped when they are not installed there.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
let React, ReactDOM, JSDOM;
try {
  const fromUi = createRequire(new URL('../../../packages/client/ui-chat/package.json', import.meta.url));
  React = fromUi('react');
  ReactDOM = fromUi('react-dom/client');
  ({ JSDOM } = createRequire(new URL('../../../package.json', import.meta.url))('jsdom'));
} catch { /* not in a Cortex checkout with its workspace installed */ }
const skip = React === undefined || typeof React.act !== 'function' ? 'React 18.3 and jsdom from the Cortex workspace are needed' : false;

function loadClient(window) {
  let exports;
  window.__ModuleLoader__ = { load: ({ factory }) => { exports = factory(name => { if (name === 'react') return React; throw new Error(name); }); } };
  new Function('window', readFileSync(`${here}../lib/client.js`, 'utf8'))(window);
  return exports;
}

test('Cancel while the install plan is loading keeps the session off', { skip }, async () => {
  const dom = new JSDOM('<!doctype html><body><div id="root"></div></body>');
  const saved = { window: globalThis.window, document: globalThis.document, fetch: globalThis.fetch };
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  let answer;
  globalThis.fetch = () => new Promise(resolve => { answer = resolve; });
  try {
    const { AidlcChip } = loadClient(dom.window);
    const lines = [];
    const snapshot = { status: 'ready', value: { enabled: true } };
    const props = {
      sessionId: 's1',
      useProjection: () => ({ active: false, started: false }),
      useSessions: select => select({ byId: { s1: { blank: true } } }),
      scope: { getSnapshot: () => snapshot, subscribe: () => () => undefined, mutate: async () => true },
      execute: async (_session, line) => { lines.push(line); return null; },
    };
    const root = ReactDOM.createRoot(dom.window.document.getElementById('root'));
    await React.act(async () => { root.render(React.createElement(AidlcChip, props)); });
    const chip = dom.window.document.querySelector('[data-testid="aidlc-chip"]');
    await React.act(async () => { chip.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.ok(dom.window.document.querySelector('[data-testid="aidlc-consent"]'), 'the popover opens while the plan loads');
    await React.act(async () => { dom.window.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape' })); });
    assert.equal(dom.window.document.querySelector('[data-testid="aidlc-consent"]'), null);
    await React.act(async () => {
      answer(new Response(JSON.stringify({ ok: true, installed: true, workspace: '/w' }), { status: 200 }));
      await new Promise(resolve => setTimeout(resolve, 20));
    });
    assert.deepEqual(lines, [], 'a cancelled check never turns AIDLC on');
    assert.equal(dom.window.document.querySelector('[data-testid="aidlc-consent"]'), null, 'and never reopens the popover');
    await React.act(async () => { root.unmount(); });
  } finally {
    Object.assign(globalThis, saved);
    dom.window.close();
  }
});
