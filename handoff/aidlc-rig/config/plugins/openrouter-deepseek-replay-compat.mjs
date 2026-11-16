// Local workaround for DeepSeek's validation of tool history without thinking.
// Changes outgoing requests only; saved messages and reasoning stay untouched.
import { readFileSync, writeFileSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
export const name = 'openrouter-deepseek-replay-compat';
// The model and the endpoint come from the rig's model route (lanes.json "model"): start.ps1 sets RIG_MODEL_ID and
// RIG_MODEL_ENDPOINT for the server it starts. Without them (the plugin copied into another profile) the shipped
// route applies.
export const targetModel = process.env.RIG_MODEL_ID || 'deepseek/deepseek-v4.1-flash-1017';
export const targetEndpoint = process.env.RIG_MODEL_ENDPOINT || 'https://openrouter.ai/api/v1/chat/completions';
const statusPath = new URL('./openrouter-deepseek-replay-compat.status.json', import.meta.url);

export function normalizePayload(payload, model = targetModel) {
  if (payload?.model !== model || !Array.isArray(payload.messages)) return payload;
  if (payload.reasoning?.enabled === false || payload.reasoning?.effort === 'none') return payload;
  const hasTools = payload.tools?.length > 0 || payload.messages.some(message =>
    message.role === 'tool' || message.tool_calls?.length > 0);
  if (!hasTools) return payload;

  let changed = false;
  const messages = payload.messages.map(message => {
    if (message.role !== 'assistant') return message;
    if (typeof message.reasoning_content === 'string' && message.reasoning_content.length > 0) return message;
    const detailsText = Array.isArray(message.reasoning_details)
      ? message.reasoning_details.filter(detail => detail?.type === 'reasoning.text' && typeof detail.text === 'string')
          .map(detail => detail.text).join('\n')
      : '';
    const rawText = typeof message.reasoning === 'string' ? message.reasoning : '';
    changed = true;
    // A space is a wire-format placeholder, not invented thinking. DeepSeek
    // rejects both a missing field and an empty string in the same tool chain.
    return { ...message, reasoning_content: detailsText || rawText || ' ' };
  });
  return changed ? { ...payload, messages } : payload;
}

export function isTargetEndpoint(input, endpoint = targetEndpoint) {
  try {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    const target = new URL(endpoint);
    return url.origin === target.origin && url.pathname === target.pathname;
  } catch {
    return false;
  }
}

export function apply(ctx) {
  ctx.effect(() => {
    const previousFetch = globalThis.fetch;
    let active = true;
    async function compatibleFetch(input, init) {
      const method = String(init?.method ?? input?.method ?? 'GET').toUpperCase();
      if (!active || method !== 'POST' || !isTargetEndpoint(input)) return previousFetch.call(globalThis, input, init);
      let body = init?.body;
      const isRequest = typeof Request !== 'undefined' && input instanceof Request;
      if (body === undefined && isRequest) body = await input.clone().text();
      if (typeof body !== 'string') return previousFetch.call(globalThis, input, init);
      let payload;
      try { payload = JSON.parse(body); } catch { return previousFetch.call(globalThis, input, init); }
      const normalized = normalizePayload(payload);
      if (normalized === payload) return previousFetch.call(globalThis, input, init);
      const headers = new Headers(init?.headers ?? (isRequest ? input.headers : undefined));
      headers.delete('content-length');
      const nextInit = { ...init, headers, body: JSON.stringify(normalized) };
      if (isRequest) return previousFetch.call(globalThis, new Request(input, nextInit));
      return previousFetch.call(globalThis, input, nextInit);
    }
    globalThis.fetch = compatibleFetch;
    const activation = randomUUID();
    try {
      writeFileSync(statusPath, JSON.stringify({ active: true, pid: process.pid, activation, startedAt: new Date().toISOString() }));
    } catch { /* The workaround does not depend on its value-free status file. */ }
    return () => {
      active = false;
      if (globalThis.fetch === compatibleFetch) globalThis.fetch = previousFetch;
      try {
        if (JSON.parse(readFileSync(statusPath, 'utf8')).activation === activation) unlinkSync(statusPath);
      } catch { /* Already removed, or a newer activation owns the file. */ }
    };
  });
}
