import { callLogReportFor, installSessionActivity } from './session-activity.js'

export function installSessionActivityGateway(gateway) {
  gateway.sessionActivity = installSessionActivity(gateway.ctx)
  return gateway.sessionActivity
}

export function callLogForGateway(gateway, payload) {
  return callLogReportFor(gateway.ctx, payload, {
    inventory: agent => gateway.toolSearchRuntime?.inventorySnapshot?.(agent, {
      readOnly: payload?.summary === true,
    }) ?? null,
  })
}
