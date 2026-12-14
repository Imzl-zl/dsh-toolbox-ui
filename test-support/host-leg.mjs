// 测试的**宿主腿归属**：同一份用例要在两代宿主上跑，但有些契约只属于某一代。
//
// 规则（PLAN R5）：共同业务两腿必跑；只属于某一代的用例在另一条腿上**带明确理由** skip，
// 不删断言、不整腿过滤、不把"某代不适用"改写成"某代也通过"。
//
// 判据是**已安装宿主包的能力**（与 lib/host-generation.js 同一套事实），不是版本号字符串：
// 0.3 的 `dsh-tools` 有 `getAll`/`setRoot`，0.2.2 有 `definitions/resolve/schemas`。
// 0.2.1 的 `presentAs/modeFor/sdkSchemas` 已不在支持窗口内，这里不再识别它。
import ToolsService from '@deepseek-ai/dsh-tools'

const shape = (() => {
  // 能力在类原型上；这里只问"这一代提供了什么"，不需要实例。
  const proto = ToolsService?.prototype ?? {}
  if (typeof proto.getAll === 'function') return 'registry'
  if (typeof proto.definitions === 'function') return 'definitions'
  return 'unknown'
})()

/** 当前测试腿的宿主代次：`0.3` / `0.2` / `unknown`。 */
export const HOST_LEG = shape === 'registry' ? '0.3' : shape === 'unknown' ? 'unknown' : '0.2'

/**
 * 用调用方的 `test` 生成**按腿注册**的函数。
 *
 * ```js
 * import test from 'node:test'
 * import { makeLegTest } from '../test-support/host-leg.mjs'
 * const on02 = makeLegTest(test, '0.2', '这条断言用的是条目 fiber ctx 的作用域枚举')
 * on02('工具加载面板：没有会话时也必须列出 MCP 条目作用域里的工具', async () => { ... })
 * ```
 *
 * 归属另一代的用例会带 skip 理由出现在报告里——不是"消失"，也不是"两腿都假装通过"。
 *
 * @param {Function} test node:test 的 test
 * @param {'0.2'|'0.3'} leg 这条契约归属的宿主代次
 * @param {string} reason 为什么只属于那一代（写进 skip 理由）
 * @returns {(name: string, fn: Function) => void}
 */
export function makeLegTest(test, leg, reason) {
  return (name, fn) => {
    if (HOST_LEG === leg) return test(name, fn)
    return test(name, { skip: `${reason}（当前腿：${HOST_LEG}，本用例归属：${leg}）` }, () => {})
  }
}

/**
 * 整个**测试文件**按腿归属时用的 skip 值。
 *
 * 用法：`test('…', { skip: legSkipReason('0.3', '这条用例要真宿主注册集合') }, async () => { … })`
 * ——`skip: undefined` 就是照常执行。**模块级静态 import 仍会在文件加载期炸掉**，所以只属于
 * 某一代的包（`dsh-tool-registry-*`、`dsh-session-store` 等）必须在用例体内 `await import()`，
 * 不能放在文件顶部：那样另一条腿拿到的是 `ERR_MODULE_NOT_FOUND`，整文件连"带理由 skip"都做不到。
 *
 * @param {'0.2'|'0.3'} leg 这条契约归属的宿主代次
 * @param {string} reason 为什么只属于那一代
 * @returns {string|undefined} skip 理由；本腿归属该用例时是 `undefined`
 */
export function legSkipReason(leg, reason) {
  if (HOST_LEG === leg) return undefined
  return `${reason}（当前腿：${HOST_LEG}，本用例归属：${leg}）`
}
