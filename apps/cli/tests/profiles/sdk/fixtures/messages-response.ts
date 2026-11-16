import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/**
 * Frame one text or tool response from the local Messages endpoint.
 * A `tool_use` block streams its arguments as one `input_json_delta`, as the
 * real Messages wire does: pi-ai rebuilds tool arguments only from those
 * deltas, so an `input` left in `content_block_start` would reach the tool
 * as `{}`.
 */
export function messagesResponse(content: Record<string, unknown>, stopReason: 'end_turn' | 'max_tokens' | 'tool_use'): string {
  const block = content.type === 'tool_use'
    ? [
      { type: 'content_block_start', index: 0, content_block: { ...content, input: {} } },
      { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: JSON.stringify(content.input ?? {}) } },
    ]
    : [{ type: 'content_block_start', index: 0, content_block: content }]
  return [
    { type: 'message_start', message: { id: 'sdk-smoke-response', model: 'deepseek-v4-pro', usage: { input_tokens: 3, output_tokens: 0 } } },
    ...block,
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ].map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('')
}

/**
 * Write the per-launch route patch the SDK profiles need: neither ships a
 * default route, so `deepseek-official` (a historical fixture label) is
 * declared outright over pi-ai's Messages protocol at the loopback fixture.
 * Adaptive thinking carries the requested effort as `output_config.effort`.
 * @param dir - scratch directory that receives `route.patch.yml`.
 * @param port - port of the local Messages fixture.
 * @returns the patch path, for a `--patch` argument.
 */
export async function writeMessagesRoutePatch(dir: string, port: number): Promise<string> {
  const model = (id: string): string[] => [
    `          - id: ${id}`,
    '            contextWindow: 1000000',
    '            maxTokens: 384000',
    '            reasoningEfforts:',
    '              off:',
    '              high: high',
    '              max: max',
  ]
  const path = join(dir, 'route.patch.yml')
  await writeFile(path, [
    '- id: llm-pi-ai',
    '  config:',
    '    providers:',
    '      deepseek-official:',
    '        api: anthropic-messages',
    '        apiKeyEnv: DEEPSEEK_API_KEY',
    `        baseURL: ${JSON.stringify(`http://127.0.0.1:${port}`)}`,
    '        compat:',
    '          forceAdaptiveThinking: true',
    '        models:',
    ...model('deepseek-v4-pro'),
    ...model('deepseek-v4-flash'),
    '',
  ].join('\n'))
  return path
}
