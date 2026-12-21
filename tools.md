# 工具速查

- 全量测试与真实 Web 验证：按 [README](README.md#开发) 在仓库根运行 `npm test` 和 `dsh web`。`npm test` 含真实宿主集成与 stdio MCP 子进程。
- RPC 契约：编辑单一来源 `lib/rpc-contract.js`，运行 `npm run contract:write` 后执行 `npm run contract:check`。`lib/typert.js` 和 `lib/client.js` 的契约段是生成物，不得手改；`lib/index.js` 的宿主方法装配由同一检查校验。
- 客户端产物：编辑 `lib/client/*.js` 分片，运行 `npm run client:write` 后执行 `npm run client:check`。`lib/client.js` 是拼装产物，不得直接手改。
- 宿主矩阵：在仓库根运行 `node scripts/host-matrix.mjs --host <版本>`，每腿使用独立安装树。可用版本与依赖面以 `scripts/host-presets.mjs` 为唯一清单，并同步 `.github/workflows/ci.yml`。
