import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { parse } from 'yaml'

// 发布渠道（RC → npm `next` + GitHub pre-release；正式版 → npm `latest` + 正式 Release）是发布里
// 唯一一条「写错不会红、只会安静把用户带到错误版本上」的规则：
//   · RC 走 `latest` → 仍停在 0.2.1 及更早宿主、按 `^1` 安装的 1.16.4 用户被自动升到 peer 窗口
//     已经挡掉的 2.x RC；
//   · 正式版标成 pre-release → `releases/latest` 不再指向它。
// 所以断言落在**解析后的真实文本结构**上：判定只有一处 `case`，两条分支各自产出正确的渠道，
// 而 publish 与 `gh release create` 只消费那处输出（不在 YAML 里把同样的条件抄第二遍）。
const workflow = parse(await readFile(new URL('../.github/workflows/release.yml', import.meta.url), 'utf8'))

const publishingJob = Object.values(workflow.jobs).find((job) =>
  job.steps?.some((step) => /\bnpm publish\b/.test(step.run || '')),
)
assert.ok(publishingJob, '找不到真正执行 npm publish 的 job')
const steps = publishingJob.steps
const runTexts = steps.map((step) => step.run || '').join('\n')

// 从渠道判定那一步读出两条分支各自产出的值。这是**唯一**的渠道真源：下面的期望值全部由它推导，
// 不在测试里另抄一份 `next` / `latest`。
function channelDecision() {
  const channel = steps.find((step) => /case "\$version" in/.test(step.run || ''))
  assert.ok(channel?.id, '产出渠道的那一步必须有 id，后面两步靠它的输出')
  const armOf = (prefix) => {
    const line = channel.run.split('\n').find((candidate) => candidate.trim().startsWith(prefix))
    assert.notEqual(line, undefined, `渠道判定缺少 ${prefix} 分支——两条分支都必须存在`)
    return line
  }
  const armValues = (line) => ({
    distTag: /dist_tag=([^\s;]+)/.exec(line)?.[1],
    flags: /release_flags=([^\s;]*)/.exec(line)?.[1] ?? '',
  })
  // `*-*` 是该文件里的 case 模式（「版本号里含 `-`」），`*` 是默认分支。
  return { prerelease: armValues(armOf('*-*')), stable: armValues(armOf('*)')) }
}

test('the release channel is decided in exactly one place, with both branches present', () => {
  assert.equal(
    (runTexts.match(/case "\$version" in/g) ?? []).length,
    1,
    '渠道判定必须只有一处 case：条件一旦被抄成两份，改一处忘一处就会让 RC 抢走 latest',
  )
  const { prerelease, stable } = channelDecision()

  // 预发布分支：npm next + GitHub pre-release。
  assert.equal(prerelease.distTag, 'next', '带 `-` 的版本必须发布到 npm 的 next')
  assert.equal(prerelease.flags, '--prerelease', '带 `-` 的版本必须建 pre-release')
  // 正式版分支：npm latest，且不得带 --prerelease。
  assert.equal(stable.distTag, 'latest', '正式版必须发布到 npm 的 latest')
  assert.doesNotMatch(stable.flags, /--prerelease/, '正式版分支不得带 --prerelease')

  // 反向：渠道关键字只能出现在判定里，否则就是第二份实现。
  assert.equal((runTexts.match(/--prerelease/g) ?? []).length, 1, '`--prerelease` 只该在渠道判定里出现一次')
  assert.doesNotMatch(runTexts, /--tag (?:next|latest)\b/, 'publish 不得写死 dist-tag：它是渠道判定的输出')
})

test('publish and the GitHub Release consume the single channel decision', () => {
  const publish = steps.find((step) => /\bnpm publish\b/.test(step.run || ''))
  const release = steps.find((step) => /\bgh release create\b/.test(step.run || ''))
  assert.ok(publish?.run, '找不到真正执行 npm publish 的步骤')
  assert.ok(release?.run, '找不到真正执行 gh release create 的步骤')
  // 手动触发只验证：不存在可绕过 tag 校验的发布开关；发布 job 只接受 v* tag 的 push。
  assert.equal(workflow.on?.workflow_dispatch?.inputs, undefined, '手动触发不再暴露 dry_run 等发布开关')
  assert.match(publishingJob.if || '', /github\.event_name == 'push'/, '手动触发不得进入发布 job')
  assert.match(publishingJob.if || '', /startsWith\(github\.ref, 'refs\/tags\/v'\)/, '发布 job 只接受 v* tag')
  assert.doesNotMatch(runTexts, /inputs\.dry_run/, '不得保留可绕过 tag 校验的 dry_run 分支')

  assert.equal(publish.env?.DIST_TAG, '${{ steps.channel.outputs.dist_tag }}', 'publish 必须消费渠道判定的 dist-tag')
  assert.equal(release.env?.RELEASE_FLAGS, '${{ steps.channel.outputs.release_flags }}', 'Release 必须消费同一处判定')
  const createCommand = release.run.split('\n').filter((line) => /\bgh release create\b/.test(line)).join('\n')
  assert.match(createCommand, /--verify-tag/, 'create 仍要校验 tag')

  // 把判定结果代回去，得到两条分支上**真正会执行**的命令。
  const { prerelease, stable } = channelDecision()
  const effectivePublish = (arm) => publish.run.replace(/"\$\{DIST_TAG\}"/g, `"${arm.distTag}"`)
  const effectiveCreate = (arm) => createCommand.replace(/\$\{RELEASE_FLAGS\}/g, arm.flags)

  assert.match(effectivePublish(prerelease), /npm publish "\.\/\$\{artifact\}" --tag "next"/)
  assert.match(effectivePublish(stable), /npm publish "\.\/\$\{artifact\}" --tag "latest"/)
  assert.match(effectiveCreate(prerelease), /--prerelease/)
  assert.doesNotMatch(effectiveCreate(stable), /--prerelease/)
})

test('an existing npm version must match the verified artifact before publish is skipped', () => {
  const publish = steps.find((step) => /\bnpm publish\b/.test(step.run || ''))
  assert.ok(publish?.run, '找不到真正执行 npm publish 的步骤')
  assert.match(publish.run, /mapfile -t artifacts/, '必须枚举并限制唯一制品')
  assert.match(publish.run, /exactly one \.tgz/, '多个 tgz 时不得任选一个')
  assert.match(publish.run, /createHash\('sha512'\)/, '必须从即将发布的制品计算 SRI')
  assert.match(publish.run, /dist\.integrity/, '必须读取 npm 上的 dist.integrity')
  assert.match(publish.run, /already exists with different integrity/, '同版本不同制品必须失败')
  assert.match(publish.run, /query_status/, '必须保留 npm view 的退出码')
  assert.match(publish.run, /E404\|404 Not Found\|No match found/, '只有明确的 404 才能视为尚未发布')
  assert.match(publish.run, /refusing to guess that the version is absent/, '网络或认证查询失败不得降级为发布')
})
