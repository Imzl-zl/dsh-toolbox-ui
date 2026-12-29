import assert from 'node:assert/strict'
import test from 'node:test'
import vm from 'node:vm'
import { renderClient } from '../scripts/build-client.mjs'

const source = renderClient().replace('exports.inject = pluginInject;', `exports.inject = pluginInject;
exports.copyTest = { ServerDetail, t, EN_DICT, RU_DICT, setLocale: (locale) => { localeActive = locale; localeT = (key) => locale === 'ru' ? (RU_DICT[key] ?? EN_DICT[key] ?? key) : locale === 'en' ? (EN_DICT[key] ?? key) : key; } };`)
const react = {
  Fragment: Symbol('Fragment'),
  createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
  useCallback: (fn) => fn, useEffect() {}, useMemo: (fn) => fn(),
  useRef: (value) => ({ current: value }), useState: (value) => [value, () => {}],
}
let client
vm.runInNewContext(source, { console, window: { __ModuleLoader__: { load(definition) { client = definition.factory(() => react) } } } })
const { ServerDetail, t, RU_DICT, setLocale } = client.copyTest
function* nodes(tree) {
  if (Array.isArray(tree)) { for (const child of tree) yield* nodes(child); return }
  if (!tree || typeof tree !== 'object') return
  yield tree
  yield* nodes(tree.children)
}

test('header labels and reveal accessibility follow the active locale', () => {
  const expected = {
    zh: ['请求头', '请求头 Authorization', '显示/隐藏 请求头 Authorization'],
    en: ['Headers', 'Header Authorization', 'Show/hide Header Authorization'],
    ru: ['Заголовки', 'Заголовок Authorization', 'Показать/скрыть Заголовок Authorization'],
  }
  for (const [locale, [heading, label, aria]] of Object.entries(expected)) {
    setLocale(locale)
    const tree = ServerDetail({ server: { serverName: 'test', managed: true, headers: { Authorization: '__DSH_MCP_REDACTED__' } }, tools: [], revealed: {} })
    const all = [...nodes(tree)]
    assert.ok(all.some((node) => node.type === 'b' && node.children[0] === heading), locale)
    const row = all.find((node) => node.props.field === 'headers')
    assert.equal(row.props.label, label)
    const revealNode = [...nodes(row.type(row.props))].find((node) => node.props.field === 'headers')
    const button = [...nodes(revealNode.type(revealNode.props))].find((node) => node.type === 'button')
    assert.equal(button.props['aria-label'], aria)
  }
})

test('Russian reveal prefixes separate the value and host-shadow copy uses masculine agreement', () => {
  setLocale('ru')
  assert.equal(t('显示原值：') + 'URL', 'Показать исходное значение: URL')
  assert.equal(t('隐藏原值：') + 'URL', 'Скрыть исходное значение: URL')
  const text = RU_DICT['另有一个同名的宿主管辖 MCP 服务器，由 DSH 的 MCP 管理器挂载。本面板这一行可正常编辑；要改宿主管辖的那条，请到宿主侧（profile / 其它插件 / 设置页）。']
  assert.match(text, /ещё один MCP-сервер/)
})
