// 被验证的插件根：矩阵 --artifact 注入解包后的发行制品；普通开发/测试用当前 checkout。
// 真实会话用例必须经这里加载插件模块，避免矩阵里源码副本与 tgz 各测一半、绿灯不代表制品。
import { fileURLToPath, pathToFileURL } from 'node:url'
import { join, resolve } from 'node:path'

const configured = process.env.DSH_RELEASE_PLUGIN_ROOT
export const pluginRoot = typeof configured === 'string' && configured.trim() !== ''
  ? resolve(configured)
  : fileURLToPath(new URL('..', import.meta.url))

export const pluginModuleUrl = (relativePath) => pathToFileURL(join(pluginRoot, relativePath)).href
