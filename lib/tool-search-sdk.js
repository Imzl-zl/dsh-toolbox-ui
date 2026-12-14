// `tools:sdk` 手册（PTC 绑定段）的渲染器：**按宿主代次懒解析**，不静态导入任何代次专有包。
//
// 为什么不能静态导入：0.3 的渲染器在 `@deepseek-ai/dsh-tool-registry-ptc`，而 DSH 0.2 **没有这个包**
// （对应的是 `dsh-tool-executor-ptc`）。静态 `import` 会让同一个插件在 0.2 上模块解析失败、
// 整个入口起不来——这正是"单包双代"必须先修的那类阻断。
//
// 两条纪律：
//   1. 渲染器必须用**宿主那一份**（语言/格式/转义规则与宿主手册一致），经 `ctx.loader.import`
//      解析；loader 缺席的单测里，0.3 形状才退回本包依赖，0.2 形状明确 unsupported（不猜）。
//   2. 裁剪前先自检 `render(全集) === 宿主原文`：不等就不裁（沿用宿主原文）并记诊断。
//      它检测的是"输入/后处理不一致"（别的插件改写了段、我们的定义集不全），不是版本漂移。
//
// 语言差异（0.2 保留旧行为，不静默删）：0.2 同时有 TypeScript 与 Python 渲染器
// （`renderToolsSdk`/`renderToolsSdkPy`、`jsonSchemaToTs`/`jsonSchemaToPy`）；0.3.0-rc.1 只有 TS。
// 所以渲染入口显式收 `language`，由调用方传宿主 PTC 运行时的真实语言，而不是在这里假设 TS。

import { TOOLS_SHAPE, detectToolsShape, ptcRendererModules, toolsServiceOf } from './host-generation.js'

/**
 * 建立 SDK 渲染器（异步解析宿主模块，调用方 await `ready` 或读 `status()`）。
 *
 * @param {object} ctx 插件 context（需要 `ctx.loader.import` 与 tools 服务）
 * @param {{shape?: string}} [options] 已判定的 tools 形状；省略则按 ctx 现判（只判一次）
 * @returns {{ready: Promise<void>, render: Function|undefined, typeOf: Function|undefined, status: Function}}
 */
export function createSdkRenderer(ctx, options = {}) {
  const shape = options.shape ?? detectToolsShape(toolsServiceOf(ctx)).shape
  const candidates = ptcRendererModules(shape)
  const state = { module: undefined, shape, source: 'pending', reason: undefined }
  const ready = (async () => {
    if (candidates.length === 0) {
      state.source = 'unsupported-shape'
      state.reason = `unknown host tools shape: ${shape}`
      return
    }
    const loader = ctx?.loader
    const failures = []
    if (typeof loader?.import === 'function') {
      for (const name of candidates) {
        try {
          const module = await loader.import(name)
          // 宿主给了模块就用它——即使里面没有渲染器（那是宿主缺陷，如实报 unsupported，
          // 不拿本包另一份实现顶替：渲染规则必须与宿主手册同源）。
          if (module !== null && typeof module === 'object') {
            state.module = module
            state.source = 'host-loader'
            return
          }
          failures.push(`${name}: empty module`)
        } catch (error) {
          failures.push(`${name}: ${error?.message ?? String(error)}`)
        }
      }
    }
    // 只有 0.3 形状允许退回本包依赖：那正是本包的 devDependency；0.2 的渲染器包不在本包依赖里，
    // 凭 cargo-cult 去 import 只会在运行时变成一次假成功。
    if (shape === TOOLS_SHAPE.REGISTRY) {
      try {
        state.module = await import('@deepseek-ai/dsh-tool-registry-ptc')
        state.source = 'plugin-dependency'
        state.reason = failures.join('; ') || 'host loader did not resolve the PTC registry package'
        return
      } catch (error) {
        failures.push(`plugin dependency: ${error?.message ?? String(error)}`)
      }
    }
    state.source = 'unresolved'
    state.reason = failures.join('; ')
  })()

  const render = (schemas, programFormat, language) => {
    const module = state.module
    const fn = language === 'python' && typeof module?.renderToolsSdkPy === 'function'
      ? module.renderToolsSdkPy
      : module?.renderToolsSdk
    if (typeof fn !== 'function') return undefined
    return programFormat === undefined ? fn(schemas) : fn(schemas, programFormat)
  }
  const typeOf = (schema, language) => {
    const module = state.module
    const fn = language === 'python' && typeof module?.jsonSchemaToPy === 'function'
      ? module.jsonSchemaToPy
      : module?.jsonSchemaToTs
    return typeof fn === 'function' ? fn(schema) : undefined
  }
  return {
    ready,
    render,
    typeOf,
    status: () => ({
      state: typeof state.module?.renderToolsSdk === 'function' ? 'ready' : 'unsupported',
      shape: state.shape,
      source: state.source,
      languages: typeof state.module?.renderToolsSdkPy === 'function' ? ['typescript', 'python'] : ['typescript'],
      ...state.reason === undefined ? {} : { reason: state.reason },
    }),
  }
}

/**
 * 裁剪判定。**纯函数**：同样输入同样输出，不发请求、不做缓存。
 *
 * 顺序即正确性：
 * 1. 没有 schema → 放弃（`no-schemas`）；
 * 2. `render(全集, format?)` 与宿主原文逐字节比，不等 → `premise-mismatch`；
 * 3. 过滤掉 `drop` 里的名字；一个都没少 → `no-drop`；
 * 4. 重渲染子集 → 成功。
 *
 * @param {{hostText: string, schemas: object[]|undefined, drop: Set<string>, render: Function, programFormat?: string}} options
 * @returns {{ok: true, text: string, dropped: number}
 *         | {ok: false, reason: 'no-schemas'|'premise-mismatch'|'no-drop'|'render-threw'}}
 */
export function trimSdkText({ hostText, schemas, drop, render, programFormat }) {
  if (!Array.isArray(schemas) || schemas.length === 0) return { ok: false, reason: 'no-schemas' }
  const renderWith = (list) => (programFormat === undefined ? render(list) : render(list, programFormat))
  let full
  try { full = renderWith(schemas) } catch { return { ok: false, reason: 'render-threw' } }
  if (typeof full !== 'string' || full !== hostText) return { ok: false, reason: 'premise-mismatch' }
  const kept = schemas.filter((entry) => !drop.has(entry?.name))
  if (kept.length === schemas.length) return { ok: false, reason: 'no-drop' }
  let text
  try { text = renderWith(kept) } catch { return { ok: false, reason: 'render-threw' } }
  if (typeof text !== 'string') return { ok: false, reason: 'render-threw' }
  return { ok: true, text, dropped: schemas.length - kept.length }
}
