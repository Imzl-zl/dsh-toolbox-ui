import { TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import { loaderOf } from '../host-runtime.js'
import { applyRemoteMethods } from '../remote-wiring.js'
import { COMPACTOR_METHODS, COMPACTOR_SERVICE } from '../rpc-contract.js'
import { commitPatch, readPatch, withPatchWrite } from '../patch-store.js'
import { pluginPatchIdentity } from '../plugin-config-patch.js'
import {
  COMPACTOR_MODES,
  DEFAULT_COMPACTOR_CONFIG,
  FILTER_CATEGORIES,
  FILTER_SPECS,
  SUPPORTED_FILTERS,
  SUPPORTED_TOOLS,
  assertCompactorSettingsPayload,
  effectiveCompactorConfig,
  readCompactorConfig,
  setCompactorConfigInPatch,
} from './config.js'
import { createWasmCompactor } from './wasm-host.js'
import { CompactorSidecarStore } from './sidecar.js'
import { CompactorAuditLog } from './audit.js'
import { installCompactorHook } from './post-execute.js'
import { createRecallToolManager } from './recall-tool.js'

export class OutputCompactorGateway extends TypertRemoteService {
  static inject = ['tools']

  constructor(ctx, config = {}) {
    super(ctx, COMPACTOR_SERVICE)
    this._config = readCompactorConfig(config)
    this._wasm = createWasmCompactor(config?.__compactorRuntime?.wasm)
    this._sidecar = new CompactorSidecarStore({
      ...(config?.__compactorRuntime?.sidecar ?? {}),
      getPolicy: () => this._config.recall,
    })
    this._audit = new CompactorAuditLog(config?.__compactorRuntime?.audit)
    this._runtime = {
      getConfig: () => this._config,
      wasm: this._wasm,
      sidecar: this._sidecar,
      audit: this._audit,
      recallAvailable: () => this._recall.isRegistered(),
    }
    this._recall = createRecallToolManager(ctx, this._runtime)
    this._disposeHook = installCompactorHook(ctx, this._runtime)
    this._recall.sync()
    ctx.effect(() => () => {
      this._disposeHook?.()
      this._recall.dispose()
      this._wasm.dispose()
    }, 'dsh-toolbox.outputCompactor')
    initCompactorRemotes(this)
  }

  async status() {
    const [wasm, sidecar] = [this._wasm.status(), await this._sidecar.usage()]
    return {
      service: COMPACTOR_SERVICE,
      mode: this._config.mode,
      filters: [...this._config.filters],
      recallToolRegistered: this._recall.isRegistered(),
      wasm,
      sidecar,
      supportedModes: [...COMPACTOR_MODES],
      supportedFilters: [...SUPPORTED_FILTERS],
      supportedFilterSpecs: FILTER_SPECS.map((spec) => ({ ...spec, selectors: [...spec.selectors] })),
      supportedCategories: [...FILTER_CATEGORIES],
      supportedTools: [...SUPPORTED_TOOLS],
    }
  }

  async settings() {
    return {
      settings: structuredClone(this._config),
      defaults: structuredClone(DEFAULT_COMPACTOR_CONFIG),
      supportedModes: [...COMPACTOR_MODES],
      supportedFilters: [...SUPPORTED_FILTERS],
      supportedFilterSpecs: FILTER_SPECS.map((spec) => ({ ...spec, selectors: [...spec.selectors] })),
      supportedCategories: [...FILTER_CATEGORIES],
      supportedTools: [...SUPPORTED_TOOLS],
    }
  }

  async updateSettings(payload) {
    const validated = assertCompactorSettingsPayload(payload)
    const mergeSettings = () => {
      const current = this._config
      if (payload.expectedFilters && JSON.stringify(payload.expectedFilters) !== JSON.stringify(current.filters)) {
        throw new Error('过滤器已在其他窗口更新，请刷新后重试')
      }
      return effectiveCompactorConfig({
        ...current, ...validated,
        recall: validated.recall ? { ...current.recall, ...validated.recall } : current.recall,
      })
    }
    const identity = pluginPatchIdentity()
    let persisted = false
    const diagnostics = []
    if (loaderOf(this.ctx)) {
      await withPatchWrite(this.ctx, async () => {
        const state = await readPatch(this.ctx)
        const nextConfig = mergeSettings()
        const nextContent = setCompactorConfigInPatch(state.content, nextConfig, identity)
        const committed = await commitPatch(this.ctx, state, nextContent, {
          entryId: identity.id,
          expect: 'present',
          applyLive: () => {
            this._config = nextConfig
            this._recall.sync()
          },
        })
        persisted = committed.persisted
        diagnostics.push(...committed.diagnostics)
      })
    } else {
      this._config = mergeSettings()
      this._recall.sync()
      diagnostics.push('loader 不可用：仅更新运行期配置，未写入 profile patch')
    }
    return {
      persisted,
      live: 'applied',
      diagnostics,
      settings: structuredClone(this._config),
      recallToolRegistered: this._recall.isRegistered(),
    }
  }

  async stats() {
    await this._audit.flush()
    return {
      ...this._audit.snapshot(),
      sidecar: await this._sidecar.usage(),
    }
  }

  async clearSidecar() {
    const result = await this._sidecar.clear()
    this._recall.sync()
    return {
      persisted: true,
      live: 'applied',
      diagnostics: [],
      removed: result.removed,
      recallToolRegistered: this._recall.isRegistered(),
      sidecar: await this._sidecar.usage(),
    }
  }
}

const initCompactorRemotes = applyRemoteMethods(OutputCompactorGateway, COMPACTOR_METHODS)
