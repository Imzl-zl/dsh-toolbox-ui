// 测试侧的宿主 PTC 渲染器：`renderToolsSdk`（`tools:sdk` 手册的实现）在两代宿主里住在**不同包**，
// 所以测试不能在模块顶层静态 import 其中任何一个——那样另一条腿会在**加载期**抛
// `ERR_MODULE_NOT_FOUND`，整文件连"带理由 skip"都做不到。
//
// 包名不是这里另抄一份清单：测试腿 → 形状 → 候选包，形状到候选包的映射来自
// `lib/host-generation.js` 的 `ptcRendererModules`（产品判定代次的同一套事实）。
//
// 缺包时**抛错**，不退化成 `undefined`：退化的结果是裁剪用例静默失效（trim 退回原文），
// 断言变绿而功能没跑——那正是本项目最不能接受的假绿。
import { HOST_LEG } from './host-leg.mjs'
import { TOOLS_SHAPE, ptcRendererModules } from '../lib/host-generation.js'

/** 测试腿 → tools 形状。与 host-leg.mjs 的判据同源（能力，不是版本号）。 */
const SHAPE_OF_LEG = Object.freeze({
  '0.3': TOOLS_SHAPE.REGISTRY,
  '0.2': TOOLS_SHAPE.DEFINITIONS,
})

const shape = SHAPE_OF_LEG[HOST_LEG]
if (shape === undefined) {
  throw new Error(`无法解析宿主 PTC 渲染器：测试腿 "${HOST_LEG}" 不是已知的宿主代次（0.3 / 0.2）`)
}

const failures = []
let resolved
for (const candidate of ptcRendererModules(shape)) {
  let module
  try {
    module = await import(candidate)
  } catch (error) {
    failures.push(`${candidate}: ${error?.message ?? String(error)}`)
    continue
  }
  if (typeof module?.renderToolsSdk !== 'function') {
    failures.push(`${candidate}: 模块里没有导出 renderToolsSdk`)
    continue
  }
  resolved = module
  break
}
if (resolved === undefined) {
  throw new Error(`无法解析宿主 PTC 渲染器（测试腿 ${HOST_LEG}）：${failures.join('; ')}`)
}

/** 这一腿真实宿主的 PTC 渲染器模块（0.3 = registry-ptc，0.2.2 = executor-ptc）。 */
export const rendererModule = resolved

/** 这一腿宿主渲染 `tools:sdk` 手册的函数；测试把它当 oracle（期望值由宿主自己算出来）。 */
export const renderToolsSdk = resolved.renderToolsSdk
