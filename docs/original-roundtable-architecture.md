# 原圆桌平台：架构与运行流程

本文依据仓库中保留的原圆桌功能代码梳理，范围为角色管理、人物角色生成、圆桌讨论、实时消息与数据存储，不包含后来新增的企业方案评估模块。

这里的“原圆桌”指当前仓库中的既有圆桌实现，并非对某个历史 Git 提交的还原。图中的行为以实际代码为准，部分 README 中描述的能力尚未完整实现，见文末边界说明。

## 1. 平台整体架构

平台采用模块化单体：React 提供界面，FastAPI 提供业务接口，Python Agent 引擎负责角色生成和讨论调度。PostgreSQL 保存业务数据，Redis 提供讨论事件广播，文件系统保存角色 Skill。

```mermaid
flowchart TB
    User[用户浏览器]
    subgraph Web[前端]
        UI[React 主站：登录、角色管理、圆桌房间]
        AuditUI[React 审计后台]
    end
    Nginx[Nginx：静态资源与接口代理]
    subgraph Server[Python 服务]
        API[FastAPI 主后端]
        Auth[用户与 JWT 认证]
        Character[角色管理与生成服务]
        Discussion[讨论业务服务]
        Stream[SSE 实时接口]
        AuditAPI[FastAPI 审计后端]
    end
    subgraph Engine[Agent 引擎]
        Generator[女娲角色生成 Agent]
        Orch[Python Orchestrator 圆桌调度器]
        Agents[多个角色 Deep Agent]
    end
    PG[(PostgreSQL：用户、角色、讨论、消息、审计)]
    Redis[(Redis Pub/Sub：讨论事件)]
    Files[文件系统：SKILL.md 与 references]
    LLM[OpenAI 兼容模型 API]
    Search[Tavily 搜索 API]

    User --> UI
    User --> AuditUI
    UI --> Nginx
    AuditUI --> Nginx
    Nginx --> API
    Nginx --> AuditAPI
    API --> Auth
    API --> Character
    API --> Discussion
    API --> Stream
    Auth --> PG
    Character --> PG
    Character --> Files
    Character --> Generator
    Generator --> LLM
    Generator --> Search
    Generator --> Files
    Discussion --> PG
    Discussion --> Orch
    Orch --> Agents
    Orch --> LLM
    Agents --> LLM
    Agents --> Files
    Orch -->|事件回调经讨论服务发布| Redis
    Redis --> Stream
    Stream -->|HTTP SSE| UI
    Stream -->|断线补偿读取| PG
    AuditAPI -->|读取业务审计| PG
```

本地开发时，Vite 直接代理 `/api` 到 FastAPI；Docker 部署时，Nginx 承担静态文件托管和代理。图中的 Nginx 对应完整容器部署路径。

## 2. 用户从角色准备到完成讨论

角色是预先准备的资产，不是在每轮圆桌中重新生成。用户可以手动创建和编辑 Skill，也可以使用人物生成管线，或者从公开画廊复制已有角色。

```mermaid
flowchart TD
    A[注册或登录] --> B{是否已有可用角色}
    B -->|有| G[输入主题、选择角色、设置讨论时长]
    B -->|没有| C{准备角色的方式}
    C --> D[手动创建与编辑 Skill]
    C --> E[输入人物信息，调用女娲生成]
    C --> F[从公开画廊复制角色]
    D --> Ready[角色进入 ready 状态]
    E --> Check{生成是否成功}
    Check -->|成功| Ready
    Check -->|失败| Fix[查看错误、修正配置后重试]
    Fix --> E
    F --> Ready
    Ready --> G
    G --> H[创建讨论并校验角色]
    H --> I[后台启动圆桌调度器]
    I --> J[主持人开场]
    J --> K[多轮思考、竞争发言与流式展示]
    K --> L[轮次边界检测到讨论时长到达]
    L --> M[主持人总结]
    M --> N[保存完成状态，查看历史消息]
```

创建讨论时，后端校验所选角色存在、状态为 `ready`、属于当前用户，以及对应 Skill 文件存在。请求模型限制角色数量为 1～10，讨论时长为 60～3600 秒，默认 600 秒。

## 3. 圆桌核心循环

这套系统的核心是“每轮所有角色判断是否发言，再由调度器选择一位发言”。它不是每轮让全部角色都输出完整长回答，也不是固定顺序轮流发言。

```mermaid
flowchart TD
    A[创建 Orchestrator] --> B[加载每个角色的 Skill 与提示词]
    B --> C[为每个角色创建独立 Deep Agent]
    C --> D[主持人调用模型，流式输出开场]
    D --> E{还在讨论时长内}
    E -->|否| S[主持人汇总讨论内容]
    S --> T[发送总结与 discussion_end 事件]
    T --> U[业务服务保存 completed 状态]
    E -->|是| F[开始新一轮，构造共享讨论上下文]
    F --> G[并发调用各角色的快速思考模型]
    G --> H[收集 decision、confidence、reasoning]
    H --> I{检测到用户插话标记}
    I -->|是| R[取消或丢弃本轮思考结果，重新进入循环]
    R --> E
    I -->|否| J[思考超时或失败者降级为 wait]
    J --> K{是否有人选择 speak}
    K -->|是| L[选取 confidence 最高的候选角色]
    K -->|否| M[从本轮决策中随机选择一名强制发言]
    L --> N[给选中角色提供话题与历史，调用 Deep Agent]
    M --> N
    N --> O[流式读取模型文本，推送发言片段]
    O --> P{是否得到有效发言}
    P -->|否| Q[尝试非流式补偿，仍为空则使用超时说明]
    P -->|是| V[发布发言结束事件]
    Q --> V
    V --> W[追加调度器内存历史，保存完整发言]
    W --> E
```

关键实现细节：

- **快速思考**：实际主路径是 `_agent_think_with_metrics` → `_agent_think_fast` → `ChatOpenAI`，绕过完整 Deep Agent 图以减少开销。单轮采用共同的 35 秒等待上限。
- **真正发言**：调用选中角色的 Deep Agent，通过 `astream_events(version="v2")` 提取模型流事件；失败时可退回 `ainvoke` 后分块发送。
- **角色独立性**：每个角色各有 Agent 实例及 `thread_id`，但所有角色在每轮判断时获得由调度器构造的讨论上下文。
- **上下文裁剪**：快速思考主要取最近 50 条角色消息并截断单条内容，以及最近 10 条用户发言；发言阶段也按角色与用户消息分别组织历史。
- **时间边界**：在轮次边界检查总时长，并非到点立即中止正在进行的模型调用，所以实际结束时间可能晚于设定时长。Agent 初始化和主持人开场也计入开始后的墙钟时间。
- **confidence 含义**：它用于发言权竞争，不是事实正确率或专业可信度证明。现有提示词还要求随机化数值，不能据此判断答案质量。

## 4. 用户插话如何进入讨论

用户插话不是直接调用某个角色，也不是强制指定下一位发言者。它先写入共享讨论上下文，再向调度器设置中断标记。

```mermaid
sequenceDiagram
    participant U as 用户与 React 房间
    participant API as DiscussionService
    participant DB as PostgreSQL
    participant O as Orchestrator
    participant R as Redis 与 SSE
    U->>API: POST /discussions/{id}/intervene
    API->>API: 校验讨论归属与运行状态
    API->>O: 将用户文字追加到 messages
    API->>DB: 保存 user_intervene 与审计记录
    API->>O: signal_interrupt 设置标记
    API->>R: 发布 user_intervened
    R-->>U: 显示用户发言
    alt 正在等待本轮思考结果
        O->>O: 等待点检查标记，丢弃结果并重新进入循环
    else 正在输出角色发言
        O->>O: 本次发言结束后检查标记，继续下一轮
    end
    O->>O: 新上下文包含用户插话
```

这是协作式中断：并不保证用户一发送，正在输出的角色就立即停止。当前思考等待也不通过单独的抢占机制立即唤醒。

## 5. 实时消息、数据库和断线恢复

事件回调先向 Redis 发布，再按事件类型写入数据库。流式片段用于即时展示，完整发言结束后才作为完整消息落库。

```mermaid
sequenceDiagram
    participant UI as React DiscussionRoom
    participant API as FastAPI
    participant O as Orchestrator
    participant H as 事件处理回调
    participant R as Redis Pub/Sub
    participant S as SSE 路由
    participant P as PostgreSQL
    UI->>API: POST /api/v1/discussions
    API->>P: 保存讨论与参与角色
    API->>O: asyncio.create_task 启动后台执行
    API-->>UI: 返回讨论 ID
    UI->>S: GET /discussions/{id}/stream
    S->>R: 订阅 discussion:{id}:events
    loop 开场、思考、发言与总结
        O->>H: on_event 类型与数据
        H->>R: publish 事件
        R-->>S: 推送实时消息
        S-->>UI: SSE event 与 data
        opt 完整消息或需记录的事件
            H->>P: 保存消息或审计数据
        end
    end
    UI->>API: GET /discussions/{id}/messages
    API->>P: 查询完整历史
    P-->>API: 消息列表
    API-->>UI: 加载或回放完整内容
```

SSE 路由还实现了以下补偿分支，但需要调用方显式传入 `after`：

```mermaid
flowchart TD
    A[建立 SSE 连接] --> B{请求是否携带 after 时间戳}
    B -->|没有| G[订阅 Redis，接收后续实时事件]
    B -->|有| C[从 PostgreSQL 查询之后的消息，最多 200 条]
    C --> D{本次查询数量大于 20}
    D -->|是| E[发送 catchup_summary，并取查询结果最后 20 条]
    D -->|否| F[发送查询到的消息]
    E --> H[逐条发送 catchup_msg，最后 catchup_end]
    F --> H
    H --> G
```

注意：当前房间代码使用 `buildStreamUrl(id)`，没有显式传递 `after`。浏览器自动重连不等于已经实现可靠的时间戳追赶；房间另有通过 HTTP 加载历史的路径。数据库补偿完成之后才订阅 Redis，也存在两者之间的事件空窗。

## 6. 原人物角色生成管线

这条管线负责“先造出一个可用角色”，圆桌运行负责“使用已有角色讨论”。Tavily 主要用于前者。

```mermaid
flowchart TD
    A[用户输入人物或角色信息] --> B[创建角色与生成任务]
    B --> C[准备工作目录，复制女娲 Skill]
    C --> D[阶段 0：创建女娲 Deep Agent]
    D --> E[读取生成规范，主 Agent 调度子 Agent]
    E --> F[阶段 1：六类并行调研]
    F --> F1[著作与系统性长文]
    F --> F2[对话与访谈]
    F --> F3[表达风格]
    F --> F4[外部评价与批评]
    F --> F5[重大决策与行动]
    F --> F6[人物时间线]
    F1 --> Search[Tavily 联网检索与调研文件]
    F2 --> Search
    F3 --> Search
    F4 --> Search
    F5 --> Search
    F6 --> Search
    Search --> G[阶段 2：synthesizer 提炼心智模型]
    G --> H[阶段 3：构建 SKILL.md 与参考文件]
    H --> I[阶段 4：三个验证 Agent 检查]
    I --> J[阶段 5：两个优化 Agent 精炼]
    J --> K[同步文件到角色目录]
    K --> L[清理临时文件，统计产出文件数量]
    L --> M[设置角色状态 ready]
    E -->|生成执行抛出异常| N[角色状态 error，展示失败日志]
    Search -->|搜索认证失败等异常| N
```

六类调研 + 一个提炼 + 三个验证 + 两个优化，共配置 12 个专门子 Agent。主 Agent 通过 `task` 工具派发任务，整体生成依赖模型遵循提示词和 Skill 规范，不是一个由业务代码强制执行每条阶段边的五节点状态机。

生成服务在流正常结束后统计文件并设置 `ready`，没有额外的严格产物验收闸门。图中的三个验证 Agent 属于模型执行流程，不能视为业务代码已经强制校验了最终 `SKILL.md` 的完整性；创建圆桌时仍会检查角色文件是否存在。

阶段日志部分根据“是否已派发某类子 Agent”推断进度，所以日志写“Phase 1 完成”并不代表六个研究任务都已成功结束。你遇到的“已经派发六个子 Agent，之后 Tavily Unauthorized”正属于这种情况。

配置关系：

| 配置 | 用途 |
|---|---|
| `LLM_API_KEY`、`LLM_API_BASE`、`LLM_MODEL` | 模型推理、主持人、思考与发言、角色生成 |
| `TAVILY_API_KEY` | 原人物角色生成中的联网调研 |
| PostgreSQL 连接配置 | 用户、角色元数据、讨论、完整消息和审计 |
| Redis 连接配置 | 圆桌事件实时广播；生成日志另有自己的事件存储和推送实现 |

Tavily 缺失时工厂可以不注册搜索工具，但原人物调研规范仍要求检索；这并不自动构成可靠的离线生成模式。

## 7. 数据归属与存储

| 对象 | 存储位置 | 作用 |
|---|---|---|
| 用户 | PostgreSQL `users` | 账号、密码哈希与用户归属 |
| 角色元数据 | PostgreSQL `skills` | 角色名称、归属、状态、公开属性等 |
| 角色内容 | 文件系统 `skills/{owner_id}/{角色名}/` | `SKILL.md` 和 `references` 等文件 |
| 讨论 | PostgreSQL `discussions` | 主题、时长、状态与时间 |
| 讨论角色关联 | PostgreSQL `discussion_agents` | 某次讨论选用了哪些角色 |
| 讨论消息 | PostgreSQL `discussion_messages` | 思考结果、完整发言、用户插话与主持人消息 |
| 审计 | PostgreSQL `audit_events` 等表 | 业务事件、错误与调用统计 |
| 角色生成事件 | PostgreSQL `skill_generation_events` | 生成过程事件与日志 |
| 实时圆桌事件 | Redis Pub/Sub | 把正在发生的事件送到 SSE 连接，不是持久队列 |
| 运行中的调度器与共享上下文 | Python 进程内存 | `_active_orchestrators` 与 `Orchestrator.messages` |

角色内容保存在文件系统，因此备份数据库不等于备份了完整角色资产。

## 8. 哪些地方用了 LangGraph

```mermaid
flowchart LR
    A[顶层 Python 讨论服务] --> B[手写 Orchestrator 循环]
    B --> C[快速思考：直接 ChatOpenAI 调用]
    B --> D[角色发言：Deep Agent]
    D --> E[Deep Agents 内部的 LangGraph 图]
    F[人物生成服务] --> G[女娲 Deep Agent 与子 Agent]
    G --> H[Deep Agents 内部的 LangGraph 图]
```

原项目已经间接使用 LangGraph，但顶层圆桌没有被建模为显式的业务 `StateGraph`。人物生成工厂显式创建了内存 `MemorySaver`；圆桌角色工厂没有配置数据库 checkpointer。给每个角色设置 `thread_id` 本身也不代表已具备进程重启后的恢复能力。

## 9. 实际边界与容易误解的地方

1. **有中心调度器。** “去中心化发言”指角色自己判断是否想发言；最终发言权仍由单个 Orchestrator 裁决。
2. **讨论角色与生成子 Agent 不同。** 孔子、费曼等是圆桌参与角色；著作研究员、验证员等是创建角色时使用的临时分工。
3. **Redis 不负责执行讨论任务。** 实际任务由 FastAPI 进程中的 `asyncio.create_task` 启动，不是 Celery 或独立 Worker。
4. **进程内任务不能自动跨进程接管。** 后端重启后，原调度器和内存上下文会消失；消息可回放不等于运行任务能断点续跑。多 Worker 下插话也需要考虑调度器归属。
5. **SSE 与数据库写入不是原子事务。** 先发布 Redis 再写数据库，可能出现已展示事件但尚未持久化的窗口。
6. **并非所有 README 能力都完整落地。** `realtime/service.py` 的 `SSEManager` 和 `realtime/repository.py` 仍是占位类，真实 SSE 逻辑在 `realtime/router.py`；不能据类注释就认为已有完整连接去重或可靠追赶。
7. **安全边界需逐接口核对。** 创建与插话有用户校验，但当前 SSE 路由没有显式鉴权依赖；不能把 JWT 登录等同于所有讨论读取接口都有隔离。
8. **原流程没有企业方案产物约束。** 最终输出是讨论消息和主持人总结，不强制交付需求清单、风险台账、版本化方案或人工审批记录。
9. **删除不等于可靠取消。** 删除服务会移除活动调度器引用并将其状态设为 `error`，但主循环只检查时长，没有检查该状态或取消后台任务，因此不能认为删除操作一定立即停止模型调用。

## 10. 对照代码的位置

| 代码文件 | 对应职责 |
|---|---|
| `frontend/src/app/pages/NewDiscussion.tsx` | 创建讨论界面 |
| `frontend/src/app/pages/DiscussionRoom.tsx` | 历史加载、SSE 监听与发言展示 |
| `frontend/src/app/api/discussions.ts` | 前端讨论 API 与流地址构造 |
| `backend/services/discussion/router.py` | 创建、查询、插话等 HTTP 接口 |
| `backend/services/discussion/service.py` | 校验角色、启动后台任务、事件落库与广播 |
| `agent_engine/discussion/orchestrator.py` | 主持人、并行思考、选人、发言与总结 |
| `agent_engine/discussion/factory.py` | 读取 Skill、拼接角色提示词、创建 Deep Agent |
| `backend/services/realtime/router.py` | SSE 与基于 after 的补偿分支 |
| `agent_engine/skill_gen/agent.py` | 女娲主 Agent、12 个子 Agent 与搜索工具 |
| `backend/services/character/generation_service.py` | 生成工作目录、流式日志、文件同步、状态和审计 |
| `backend/models/` | 用户、角色、讨论、消息与审计模型 |
| `Dockerfile`、`docker-compose.yml` | 前后端构建、服务编排和基础设施 |

本文 Mermaid 代码块可直接在支持 Mermaid 的 Markdown 预览器或 GitHub 中查看。
