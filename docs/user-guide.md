[English](user-guide.en.md) | [简体中文](user-guide.md)

# 普通用户操作入口

> 第一次接触建议先看大白话版 [小白上手与 AI 协作完整指南](quickstart.zh-CN.md) 或 [本地网页控制台说明](human-gui.md)。

本页把底层命令折叠成三个问题：文件在哪、变更是否安全、误动了怎么撤回。所有路径都来自用户指定的本地清单；框架不内置机器路径，也不要求普通用户直接理解 schema。

## 查询

PowerShell 示例：

```powershell
node bin/wsg-find.mjs <keyword> --summary <local-summary.json> [--index <local-index.json>] [--json]
```

输出包含命中路径、root、kind、bytes、mtime（缺失时明确为空）以及查询模式与索引新鲜度。旧索引会自动降级为线性查询，并标出 `staleReasons`。

## 预览与分类建议

这些命令都是只读输出。`wsg-suggest` 永远返回 `DRY_RUN_SUGGESTION_ONLY`，`wsg-duplicates` 永远返回 `REVIEW_ONLY`；它们不会移动、覆盖或删除文件。

```powershell
node bin/wsg-suggest.mjs <candidates.json> --json
node bin/wsg-duplicates.mjs <index-records.json> --json
```

## 撤销

有界事务执行后，保留输出的 `manifestPath`，并用执行时的授权根和证据根回滚：

```powershell
node bin/wsg-tidy.mjs rollback <manifestPath> --root <授权根> --evidence-root <证据根>
```

回滚不信任 manifest 自述：manifest 必须位于证据根内、通过 Schema 校验且文件名与事务 ID 一致，每条源/目标路径都要落在 `--root` 内且不经过链接。任何一项有冲突（例如原位置已出现新文件、目标内容已变）时整体拒绝并保持原样；清除冲突后可再次执行。

manifest 位于证据目录，文件名为 `<transaction_id>.manifest.json`。它的 `status` 决定下一步：

- `verified`：apply 已完成；需要撤销时执行上面的回滚。
- `staged`：apply 仍在运行或已被中断（例如进程被杀）。先确认没有 apply 进程仍在运行，再回滚；回滚只核对并恢复记录为可能已写的条目。
- `outcome_unknown`：apply 中途失败，已自动恢复能恢复的条目。先按输出提示核对真实文件系统，再回滚剩余条目；已恢复的条目不会再被改动。
- `failed`：apply 在改动任何受治理文件之前就停止了，没有需要回滚的内容。
- `rolled_back`：已经回滚；再次执行不会改动文件。

回滚只在确认同样内容另有一份经过校验的副本（现存的源、刚恢复的源或完好的备份）之后才删除文件。copy 的副本在原件已不在、备份缺失或校验不过、或者源与副本其实是同一个文件时保留，并返回 hold。不要仅凭退出码判断成功。

残余风险：执行器不能证明审批真实发生；同一用户的其他进程在检查与写入之间改动文件，仍可能造成竞争；回滚默认证据根里的 manifest 由执行器写入（manifest 没有签名），所以证据根应只允许宿主与执行器写入。

## 错误码

| 码 | 含义 | 下一步 |
| --- | --- | --- |
| `WSG_E_AUTH_SCOPE` | 授权范围不足 | 停止并补充明确范围 |
| `WSG_E_PATH_CONTAINMENT` | 路径越界 | 换授权根内路径重新计划 |
| `WSG_E_LINK_OR_MOUNT` | 链接/挂载边界 | 保持 hold，单独确认 |
| `WSG_E_TARGET_CONFLICT` | 目标已存在 | 不覆盖；换目标或确认 |
| `WSG_E_STALE_INDEX` | 索引过时 | 重建索引，不把旧索引当实时 |
| `WSG_E_PARTIAL_UNKNOWN` | 部分结果未知 | 核对真实后置状态，再按 manifest 回滚 |
| `WSG_E_SCHEMA_ONLY` | 仅结构校验通过 | 看运行时预检和真实证据 |
| `WSG_E_REVIEW_ONLY` | 仅建议/候选 | 责任人确认后再单独授权 |

Vault-backed adapter 错误也只返回稳定类别，不透传底层异常或凭据状态细节：

| 码 | 含义 | 下一步 |
| --- | --- | --- |
| WSG_E_CRED_INVALID_REQUEST / WSG_E_CRED_UNSUPPORTED_VERSION | 请求或合同版本无效 | 修正合同；不要改用明文凭据 |
| WSG_E_CRED_REFERENCE_UNAVAILABLE | opaque 凭据引用不可用 | 由 vault 所有者检查引用，不要粘贴密钥 |
| WSG_E_CRED_POLICY_DENIED / WSG_E_CRED_TARGET_DENIED / WSG_E_CRED_OPERATION_DENIED | 策略、目标或操作 allowlist 拒绝 | 停止并由责任方登记明确范围 |
| WSG_E_CRED_HOST_UNTRUSTED | 主机身份未通过 | 保持 fail closed，核验宿主和网络边界 |
| WSG_E_CRED_AUTH_DENIED / WSG_E_CRED_AUTHZ_DENIED | 服务认证或业务授权拒绝 | 由服务/vault 所有者检查，不输出凭据 |
| WSG_E_CRED_TIMEOUT / WSG_E_CRED_RATE_LIMITED / WSG_E_CRED_SERVICE_UNAVAILABLE | 超时、限流或服务不可用 | 按幂等性、retryAfter 和副作用状态决定 |
| WSG_E_CRED_UNSAFE_RESPONSE / WSG_E_CRED_AUDIT_UNAVAILABLE | 输出无法安全筛选或审计不可用 | 丢弃未筛选输出并停止调用 |
| WSG_E_CRED_OUTCOME_UNKNOWN | 无法确认副作用或最终状态 | 先核对宿主后置状态，再决定重试/补偿 |

开发者可通过 `lib/user-report.mjs` 的 `describeError(code)` 与 `summarizeResult(result)` 把低层结果转换成人类可读摘要；本地路径展示可用 `humanizePathForReport()` 限制长度。
