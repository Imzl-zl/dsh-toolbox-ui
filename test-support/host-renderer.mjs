// 测试侧的宿主 PTC 渲染器：`renderToolsSdk`（`tools:sdk` 手册的实现）在两代宿主里住在**不同包**，
// 所以测试不能在模块顶层静态 import 其中任何一个——那样另一条腿会在**加载期**抛
// `ERR_MODULE_NOT_FOUND`，整文件连"带理由 skip"都做不到。
//
// 包名不是这里另抄一份清单：测试腿 → 形状 → 候选包，形状到候选包的映射来自
// `lib/host-generation.js` 的 `ptcRendererModules`（产品判定代次的同一套事实）。
//
// 缺包时**抛错**，不退化成 `undefined`：退化的结果是裁剪用例静默失效（trim 退回原文），
// 断言变绿而功能没跑——那正是本项目最不能接受的假绿。
import { TOOLS_SHAPE, ptcRendererModules } from '../lib/host-generation.js'

const shape = TOOLS_SHAPE.REGISTRY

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
  throw new Error(`无法解析宿主 PTC 渲染器：${failures.join('; ')}`)
}

/** 真实 0.3 宿主的 PTC 渲染器模块（@deepseek-ai/dsh-tool-registry-ptc）。 */
export const rendererModule = resolved

/** 这一腿宿主渲染 `tools:sdk` 手册的函数；测试把它当 oracle（期望值由宿主自己算出来）。 */
export const renderToolsSdk = resolved.renderToolsSdk
