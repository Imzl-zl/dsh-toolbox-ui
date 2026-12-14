// 测试夹具的**唯一**工具读面：按宿主真实形状取，而不是写死某一代的 API。
//
// 0.3：`tools.getAll(scope?)` 经选中的 root 读（无 registry 时它会抛 TOOL_REGISTRY_UNAVAILABLE，
//      那是组合缺件，夹具必须挂 dsh-tool-registry-native）。
// 0.2：`tools.schemas(scope?)`（0.2.2 还有 `definitions`，但 schemas 两代 0.2 都有）。
//
// 之所以放在一处：矩阵换腿时同一份用例要在两代宿主上跑，写死 `schemas()` 的用例会在 0.3 上
// 立刻红，而写死 `getAll()` 的用例在 0.2 上连方法都没有。
export function toolList(tools, scope) {
  if (typeof tools?.getAll === 'function') return tools.getAll(scope)
  if (typeof tools?.schemas === 'function') return tools.schemas(scope)
  throw new Error('tool-read: the host exposes neither getAll() nor schemas()')
}

/** 工具名（两代同义：定义/schema 都有 `name`）。 */
export function toolNames(tools, scope) {
  return toolList(tools, scope).map((entry) => entry.name)
}

/** 某个名字的工具条目（找不到返回 undefined）。 */
export function toolNamed(tools, name, scope) {
  return toolList(tools, scope).find((entry) => entry.name === name)
}
