#!/usr/bin/env node
// Rust/WASM 核心产物构建与校验闸门（与 rpc-contract.mjs / build-client.mjs 同风格）。
//
//   node scripts/build-wasm.mjs --write    # 编译 crates/compactor-core 并写出 lib/compactor/core.wasm + 校验清单
//   node scripts/build-wasm.mjs --check    # CI：校验 core.wasm 哈希、可读性、最小 ABI 往返
//   node scripts/build-wasm.mjs            # 默认 --check
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const CRATE_DIR = join(ROOT, 'crates', 'compactor-core')
const MANIFEST_PATH = join(CRATE_DIR, 'Cargo.toml')
const TARGET = 'wasm32-unknown-unknown'
const BUILT_WASM = join(CRATE_DIR, 'target', TARGET, 'release', 'dsh_compactor_core.wasm')
const OUT_DIR = join(ROOT, 'lib', 'compactor')
const OUT_WASM = join(OUT_DIR, 'core.wasm')
const OUT_META = join(OUT_DIR, 'core.wasm.json')

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

function readCrateVersion() {
  const cargoToml = readFileSync(MANIFEST_PATH, 'utf8')
  const match = /^version\s*=\s*"([^"]+)"/m.exec(cargoToml)
  if (!match) throw new Error('crates/compactor-core/Cargo.toml 缺少 version 字段')
  return match[1]
}

function readManifest(instance) {
  const { manifest, dealloc, memory } = instance.exports
  if (typeof manifest !== 'function') {
    throw new Error('core.wasm 缺少必需的 manifest() 导出')
  }
  const packed = manifest()
  const outLen = Number(packed & 0xffffffffn)
  const outPtr = Number((packed >> 32n) & 0xffffffffn)
  const outBytes = Buffer.from(new Uint8Array(memory.buffer, outPtr, outLen))
  dealloc(outPtr, outLen)
  return JSON.parse(outBytes.toString('utf8'))
}

function selfTest(bytes) {
  const mod = new WebAssembly.Module(bytes)
  const instance = new WebAssembly.Instance(mod, {})
  const { alloc, transform, manifest, dealloc, memory } = instance.exports
  if (
    typeof alloc !== 'function'
    || typeof transform !== 'function'
    || typeof manifest !== 'function'
    || typeof dealloc !== 'function'
    || !(memory instanceof WebAssembly.Memory)
  ) {
    throw new Error('core.wasm 缺少必需的线性内存 ABI 导出（alloc / transform / manifest / dealloc / memory）')
  }
  const coreManifest = readManifest(instance)
  if (coreManifest.protocol !== 1 || !Array.isArray(coreManifest.filters) || coreManifest.filters.length === 0) {
    throw new Error(`core.wasm manifest() 返回异常：${JSON.stringify(coreManifest)}`)
  }
  const input = Buffer.from(JSON.stringify({
    protocol: 1,
    filter: 'pytest-v1',
    tool: 'pwsh',
    stdout: '============================= test session starts =============================\ncollected 2 items\n\ntests/a.py::t1 PASSED\ntests/a.py::t2 PASSED\n============================== 2 passed in 0.05s ==============================\n',
    stderr: '',
    exitCode: 0,
  }), 'utf8')
  const ptr = alloc(input.length)
  new Uint8Array(memory.buffer, ptr, input.length).set(input)
  const packed = transform(ptr, input.length)
  const outLen = Number(packed & 0xffffffffn)
  const outPtr = Number((packed >> 32n) & 0xffffffffn)
  const outBytes = Buffer.from(new Uint8Array(memory.buffer, outPtr, outLen))
  dealloc(outPtr, outLen)
  const response = JSON.parse(outBytes.toString('utf8'))
  if (response.protocol !== 1 || response.decision !== 'replace' || response.streams?.stdout !== 'pytest: 2 passed in 0.05s\n') {
    throw new Error(`core.wasm 自检往返异常：${JSON.stringify(response)}`)
  }
  return coreManifest
}

function writeWasm() {
  const result = spawnSync(
    'cargo',
    ['build', '--release', '--target', TARGET, '--manifest-path', MANIFEST_PATH],
    { cwd: ROOT, stdio: 'inherit' },
  )
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
  if (!existsSync(BUILT_WASM)) throw new Error(`未找到编译产物：${BUILT_WASM}`)
  const bytes = readFileSync(BUILT_WASM)
  const coreManifest = selfTest(bytes)
  mkdirSync(OUT_DIR, { recursive: true })
  writeFileSync(OUT_WASM, bytes)
  const meta = {
    crate: 'dsh-compactor-core',
    version: readCrateVersion(),
    protocol: 1,
    target: TARGET,
    bytes: bytes.length,
    sha256: sha256(bytes),
    filters: coreManifest.filters,
  }
  writeFileSync(OUT_META, `${JSON.stringify(meta, null, 2)}\n`, 'utf8')
  console.log(`✔ 写出 lib/compactor/core.wasm（${bytes.length} bytes, ${meta.filters.length} filters, sha256=${meta.sha256.slice(0, 12)}…）`)
}

function checkWasm() {
  const problems = []
  if (!existsSync(OUT_WASM)) problems.push('缺少 lib/compactor/core.wasm（运行 npm run wasm:write）')
  if (!existsSync(OUT_META)) problems.push('缺少 lib/compactor/core.wasm.json（运行 npm run wasm:write）')
  if (problems.length === 0) {
    const bytes = readFileSync(OUT_WASM)
    const meta = JSON.parse(readFileSync(OUT_META, 'utf8'))
    const actualHash = sha256(bytes)
    const crateVersion = readCrateVersion()
    if (meta.version !== crateVersion) {
      problems.push(`core.wasm.json 版本（${meta.version}）与 Cargo.toml（${crateVersion}）不一致`)
    }
    if (meta.bytes !== bytes.length) {
      problems.push(`core.wasm 大小（${bytes.length}）与清单（${meta.bytes}）不一致`)
    }
    if (meta.sha256 !== actualHash) {
      problems.push(`core.wasm sha256（${actualHash}）与清单（${meta.sha256}）不一致`)
    }
    if (problems.length === 0) {
      try {
        const coreManifest = selfTest(bytes)
        if (JSON.stringify(meta.filters) !== JSON.stringify(coreManifest.filters)) {
          problems.push('core.wasm.json filters 清单与 core.wasm manifest() 导出不一致（运行 npm run wasm:write）')
        }
      } catch (error) {
        problems.push(error instanceof Error ? error.message : String(error))
      }
    }
  }
  if (problems.length > 0) {
    for (const problem of problems) console.error(`✖ ${problem}`)
    process.exitCode = 1
    return
  }
  const meta = JSON.parse(readFileSync(OUT_META, 'utf8'))
  console.log(`✔ core.wasm 校验通过（v${meta.version}, ${meta.bytes} bytes, ${meta.filters?.length ?? 0} filters, sha256=${meta.sha256.slice(0, 12)}…）`)
}

if (process.argv.includes('--write')) writeWasm()
else checkWasm()
