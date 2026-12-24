import { defineTool } from '@deepseek-ai/dsh-tools'
import { selectFromSidecar } from './sidecar.js'

export const RECALL_TOOL_NAME = 'output_recall'

export function createRecallToolManager(ctx, runtime) {
  let disposeTool = null

  function shouldRegister(config) {
    return config.mode === 'active'
      && Array.isArray(config.filters)
      && config.filters.length > 0
      && config.recall?.enabled === true
  }

  function sync() {
    const needed = shouldRegister(runtime.getConfig())
    if (needed && disposeTool === null) {
      disposeTool = ctx.tools.register(defineTool({
        name: RECALL_TOOL_NAME,
        description:
          'Read a targeted slice of the original uncompressed command output stored for this session. '
          + 'Prefer narrow selectors ("test:<nodeid>", "lines:<start>:<count>", "grep:<text>", "tail:<n>") over "full".',
        parameters: {
          id: {
            type: 'string',
            required: true,
            description: '16-hex recovery id printed in the [compacted ...] hint.',
          },
          selector: {
            type: 'string',
            description: 'Targeted slice selector: "test:<name>", "file:<path>", "hunk:<path>:<n>", "commit:<hash>", "lines:<start>:<count>", "grep:<text>", "tail:<n>", or "full". Defaults to "tail:80".',
          },
        },
        output: {
          schema: { type: 'string' },
          render: (_args, value) => [{ type: 'text', text: value }],
        },
        async execute(args, exec) {
          const sessionId = exec.agent?.session?.id ?? 'standalone'
          const record = await runtime.sidecar.load(args.id, sessionId)
          if (record === undefined) {
            return 'Original output is unavailable in this session cache (expired, cleared, or from another session). Re-run the original command only if its side effects are safe.'
          }
          const selected = selectFromSidecar(record, args.selector)
          runtime.audit.record({
            sessionId,
            callId: exec.callId,
            tool: record.tool,
            templateId: record.templateId,
            filter: record.filter,
            mode: runtime.getConfig().mode,
            decision: 'recall',
            reason: selected.ok ? (args.selector ?? 'tail:80') : 'selector-miss',
            rawBytes: Buffer.byteLength(record.originalContent ?? '', 'utf8'),
            afterBytes: Buffer.byteLength(selected.text, 'utf8'),
            recalled: true,
          })
          return selected.text
        },
      }))
    } else if (!needed && disposeTool !== null) {
      const dispose = disposeTool
      disposeTool = null
      dispose()
    }
  }

  function dispose() {
    if (disposeTool === null) return
    const current = disposeTool
    disposeTool = null
    current()
  }

  return { sync, dispose, isRegistered: () => disposeTool !== null }
}
