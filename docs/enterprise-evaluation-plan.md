# 企业方案评估改造方案与验收边界

## 定位与改动方向

将 MADF 的主业务扩展为企业方案评估工作台：输入业务目标、约束与现有方案，多个专业 Agent 产出需求分析、候选方案、独立评审和最终报告，由用户决定通过、拒绝或要求修改。保留既有多智能体能力与角色模块，新增独立评估领域，避免与圆桌消息状态耦合。

## 本次交付方案

- FastAPI 提供带用户隔离的创建、列表、详情、阶段执行、人工决策、Markdown 导出 API。
- LangGraph StateGraph 根据已持久化阶段路由到需求分析、架构设计、并行质量/安全评审、报告汇总。LangChain ChatOpenAI 与 Pydantic 约束模型输出。
- PostgreSQL 保存输入、结构化工作流状态、阶段产物、版本、执行记录和人工决策。每次请求执行一个阶段，成功后原子保存；失败保留上次成功状态并记录错误。页面可连续推进，关闭后通过继续评估恢复。
- 业务状态快照是本次恢复机制，不宣称实现 LangGraph 原生 checkpointer 或节点内恢复。执行中崩溃会重新执行未提交阶段，可能重复产生模型费用。
- 同一评估使用数据库行锁与版本号防止重复提交及并发覆盖；每阶段 90 秒超时，单模型调用输出最多 2500 tokens，评审并发为 2；最多三个方案版本。
- 角色为产品分析师、架构师、质量评审员、安全评审员及报告协调者；评审必须返回明确问题、严重程度和建议，不使用发言 confidence 决定质量。
- 人工通过或拒绝为终态；要求修改必须填写意见，回到架构设计并保留历史产物。通过操作记录的是用户决策，不代表客观质量认证。
- 前端提供创建、列表、阶段进度、产物与风险、错误重试、人工决策、报告下载。
- 网站根路径与默认登录跳转进入企业评估；原圆桌展示页保留在 `/roundtable-showcase`。

## 验收边界

1. 登录用户创建评估，目标及约束有长度限制；未登录不可访问，其他用户读写/导出均返回 404。
2. 按阶段执行产品分析、架构设计、两个独立并行评审、报告汇总，输出经结构化校验。
3. 重复旧版本执行或决策返回 409；模型失败不跳阶段，记录可见错误，允许重试。
4. 刷新或服务重启后，已提交阶段、历史和人工决策仍保留。执行中阶段不保证只调用一次模型。
5. 人工修改至少有一条意见；最多三个版本；未到人工确认状态不能审批；终态不能继续执行。
6. 最终 Markdown 包含输入、版本、角色产物、风险、报告、人工决策和过程记录。
7. 自动测试覆盖图路由、并行评审、结构化输出失败、超时、状态转换、审批边界与报告导出；前端执行类型检查和构建。数据库/真实模型不可用时如实记录未完成的集成验证。

## 本次不包含

组织租户、SSO/RBAC、文件上传、RAG/向量库、外部工具执行、原生图检查点、后台任务队列、Token 实际费用计费、分布式链路追踪、生产压测和自动上线。这些属于后续生产化工作，本次交付不宣称已经具备完整企业级生产保障。

## 启动与验证

安装项目依赖（包含 LangGraph、LangChain、langchain-openai）后执行 `alembic upgrade head`，按 README 启动后端和前端，登录并进入 `/evaluations`。配置沿用 `LLM_API_KEY`、`LLM_API_BASE`、`LLM_MODEL`。新增测试位于 `tests/evaluation/test_workflow.py`。

自动检查命令：

```powershell
.venv/Scripts/python.exe -m pytest tests/evaluation --confcutdir=tests/evaluation -q --timeout=20
.venv/Scripts/python.exe -m ruff check agent_engine/evaluation backend/services/evaluation backend/models/evaluation.py tests/evaluation
# frontend 目录
npm run typecheck
npm run build
npm test
# 启动前端到 127.0.0.1:5174 后，使用本机 Edge 进行模拟 API 交互验证
node scripts/check-evaluations.mjs
```

`--confcutdir` 隔离原有依赖真实 PostgreSQL/Redis 的全局测试夹具。新增 API 测试使用 SQLite 验证持久化与用户边界，不能替代 PostgreSQL 并发锁集成测试。

## 交付验证记录（2026-12-05）

| 检查 | 结果 |
|---|---|
| 新增后端测试 | 5 项通过：流程与导出、并行评审、校验失败/超时、审批限制、API 持久化/冲突/用户隔离 |
| Ruff | 新增后端模块检查通过 |
| 前端类型检查与构建 | 通过 |
| 现有前端单元测试 | 6 项通过 |
| Edge 浏览器模拟 API 交互 | 创建、执行、修改、刷新、审批、导出通过；390px 下无页面横向溢出 |
| 后端主应用导入 | 补齐已声明的 deepagents 与 Tavily 依赖后通过 |
| Alembic | 完整迁移链可生成 PostgreSQL 离线 SQL，输出 `output/evaluation/migration.sql` |

浏览器验证脚本：`frontend/scripts/check-evaluations.mjs`，截图：`output/evaluation/desktop.png`、`output/evaluation/mobile.png`。截图内容来自模拟 API，不是实际模型评估。

环境没有 `.env`，因此未执行真实模型调用、在线 PostgreSQL 迁移与 PostgreSQL 并发锁验证，也未执行 Docker 镜像构建/上线或原项目依赖数据库的完整后端测试套件。安装时 npm 报告现有依赖树含 18 项安全问题，未执行可能破坏兼容性的强制依赖升级。当前结果为开发闭环交付，生产验收仍需在配置齐全的环境完成以上集成检查。

本次运行环境 Python 为 3.14，项目声明 Python 3.12+；生产 Python 3.12 镜像兼容性尚需构建验证。Windows 沙箱内异步测试挂起，在获准的沙箱外执行后通过。
