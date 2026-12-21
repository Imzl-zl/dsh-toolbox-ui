# 项目协作

- 项目决策只写入 `docs/adr/`，由 `decision-notes` 维护。决定被取代时旧文原址保留，新旧记录互链。
- 稳定命令和生成物边界见 [tools.md](tools.md)；当前可验证状态与交接见 [memory.md](memory.md)。

## Agent skills

### Issue tracker

Issues live in GitHub Issues for `Imzl-zl/dsh-toolbox-ui` and are managed with the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the default five canonical triage labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, and `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repository: one root `GLOSSARY.md` and ADRs under `docs/adr/`. See `docs/agents/domain.md`.
