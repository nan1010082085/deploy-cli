# M2 模块审查报告（Task 1：逐模块审查 + typecheck 门禁）

- **日期**: 2026-12-04
- **范围**: M1 交付面 9 个单元——`core/{exec,config,docker,project,nginx,deploy,health}`、`cli/（index + 7 命令）`、`bin`
- **基线**: npm 0.6.2（commit 6b23fd2），143/143 测试绿；`npx tsc --noEmit` 预存在 5 报错（v0.1.0 遗留 `src/lib/tunnel.ts`×4、`src/main.ts`×1）
- **方法**: 逐单元读实现 + 对应测试（tests/core/*、tests/cli/*，13 文件 3180 行）；走读成功/失败/超时/回滚关键路径至 file:line；「承诺核对」按 对外承诺 × 实现 × 测试 三方对照，一致 ✅，不一致记发现
- **本任务不动行为**：tsc 修复为纯类型/声明层面（见文末附录），143 测试前后一致

---

## 发现总览（本报告新增；已知项/终审递延项不重复计数，见「Task 2 清单」）

| ID | 级别 | 摘要 | 位置 | 去向 |
|----|------|------|------|------|
| F1 | Important | doctor 证书工具探测（PATH `acme.sh`）与 requestCert 实际路径（`/root/.acme.sh/acme.sh`）不一致，假警告/假绿。**服务器已复现**：pyflow.icu 上 `test -x /root/.acme.sh/acme.sh` 通过，doctor 却报「未检测到 acme.sh / certbot」 | `src/cli/commands/doctor.ts:94` vs `src/core/nginx.ts:224-225` | 随批修（Task 2） |
| F2 | Important | doctor 写权限检查硬编码 `sites-available`，与 nginx 双布局探测（sites/conf.d）不一致，且漏检 sites-enabled 软链写权限。**服务器已复现**：pyflow.icu 无 sites-enabled（resolveNginxPaths→conf.d 模式，实际写 `/etc/nginx/conf.d`），doctor 却只查 sites-available 可写 | `src/cli/commands/doctor.ts:10,87-91` vs `src/core/nginx.ts:110-118,189-190` | 随批修（Task 2） |
| F3 | Important | requestCert 返回的 acme.sh 证书路径假设 `<domain>/` 目录；acme.sh 默认 EC 密钥落 `<domain>_ecc/`，路径落空后在 nginx -t 才炸、误导排查 | `src/core/nginx.ts:232-236` | 随批修（Task 2） |
| F4 | Important | 项目 name（=nginx slug）未在 loadProject/project add 校验，到 nginx 步才被 validateSlug 拒，此时 build/up 已完成（部分上线） | `src/core/project.ts:50-61`（name 只查非空）、`src/core/nginx.ts:48-52`、`src/core/deploy.ts:133-158` | 随批修（建议并入 T2#6 同批） |
| F5 | Important | ps/status/logs 的 docker 调用无超时（裸 `run`），docker daemon 挂起时 CLI 永久挂起；与 doctor 10s、流水线 600s 的防挂起口径不一致 | `src/cli/commands/ps.ts:57`、`src/cli/commands/logs.ts:63`、`src/core/health.ts:86-88` | 随批修（Task 2；logs --follow 需保持无超时） |
| F6 | Minor | reload 失败提示「保留备份 .bak」，但新建站点（!existed）根本没有 .bak，提示指向不存在的文件 | `src/core/nginx.ts:217-219` | 随批修（Task 2，文案/条件化） |
| F7 | Minor | applySite ssl:'acme' 在 requestCert 失败时保留 HTTP 块（部分成功），异常未告知「站点已上线 HTTP-only」 | `src/core/nginx.ts:257-262` | 随批修（Task 2，失败信息补状态） |
| F8 | Minor | 超时 SIGTERM/SIGKILL 只打直接子进程，`bash -c` 钩子/构建的孙进程可能成孤儿继续跑 | `src/core/exec.ts:105-106` | 随批修（低优先） |
| F9 | Minor | 子命令对 `-h/--help`/`-` 开头参数处理不一致：`project remove`、`nginx remove` 把 `--help` 当名字，报「未找到项目/非法 slug」而非用法 | `src/cli/commands/project.ts:74-84`、`src/cli/commands/nginx.ts:81-89` | 随批修（并入 T2#6 同款处理） |
| F10 | Minor | `DeployYaml.services` 仅解析不消费，模型注释承诺（compose 型 services）在流水线无落点 | `src/core/types.ts:7`（消费方不存在） | 结构性（删字段或补实现，交 Task 3） |
| F11 | Minor | 三条测试缺口：config asArray 非数组报错路径、nginx reload 失败路径、exec 超时码 124 映射均无单测 | `tests/core/config.test.ts`、`tests/core/nginx.test.ts`、`tests/core/exec.test.ts` | 随批修（随对应修复补测） |
| F12 | Minor | `'tui'` 分发在 bin.ts、USAGE 在 cli/index.ts；`main(['tui'])` 会报「未知命令: tui」，入口职责划分将在 Task 4/7 扩 bin 时放大 | `src/bin.ts:4-5`、`src/cli/index.ts:10-11,43-46` | 结构性（交 Task 4/7） |
| F13 | Minor | `runDeploy` 内 `buildSpec(project, false)` 硬编码带 ssl；deploy 无 `--no-ssl` 等价开关，acme 项目部署必须走签发（想 HTTP-only 只能 `--no-nginx` 绕行） | `src/core/deploy.ts:155` | 随批修（可选，加透传或 USAGE 说明） |

**统计（新增）：Critical 0 / Important 5 / Minor 8**；随批修 11 条（F1-F9、F11、F13），结构性 2 条（F10、F12）。

---

## 1. core/exec（`src/core/exec.ts`，145 行）

### 1.1 职责与接口
子进程执行原语 + 失败摘要。导出：`run(cmd, args, opts): Promise<ExecResult>`（exec.ts:85）、`ExecResult{code,stdout,stderr}`（:4）、`ExecOptions{cwd,env,timeoutMs,onLine}`（:10）、`Runner`（:17）、`ExecError`（:33，仅 spawn 失败与超时抛出）、`stderrSummary(stderr)`（:23）。调用方：`core/docker`、`core/nginx`、`core/deploy`、`core/health`、`cli/doctor`（均经 Runner 注入面）。

### 1.2 执行路径走读
- **成功**：spawn（stdio pipe，exec.ts:88-92）→ createLineBuffer 按 `\n` 切行回调（:47-82）→ close 后 flush 残行、resolve（:124-143）。
- **失败（非零）**：不抛，`{code}` 原样返回（:3，承诺）。
- **spawn 失败**：error 事件 → `ExecError`，code=127，stderr 塞入含命令原文的消息（:115-122）。
- **超时**：timer 到点记 `timeoutNote` + SIGTERM（:102-107）→ 3s 宽限（KILL_GRACE_MS，:44）后 SIGKILL（:106）→ close 时 code=`code ?? (timedOut ? 124 : 1)`（:131），stderr 末尾追加 `timeout: <cmd>\n`（:133），reject `ExecError`，消息=`timeout: <cmdLine>: <stderr 摘要>`（:135-140）。
- **onLine 回调异常**：try/catch 吞掉，不丢数据（:54-60）。

### 1.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 非零退出码不抛异常，经 code 返回 | :3,:142 | exec.test.ts:5 | ✅ |
| 仅 spawn 失败/超时抛 ExecError | :32,:121,:139 | exec.test.ts:38,88 | ✅ |
| 超时杀子进程（SIGTERM→3s→SIGKILL） | :102-107,:44 | exec.test.ts:38 | ✅ |
| 超时消息含命令原文 + stderr 摘要，无 stderr 时不带空尾 | :136-139 | exec.test.ts:49,64 | ✅ |
| onLine 按行、不丢行、残行补发、回调异常不崩 | :47-82 | exec.test.ts:14,28,74 | ✅ |
| stderrSummary 优先错误行、否则尾部 | :23-30 | docker.test.ts:147,165 | ✅（匹配集缺 emerg/alert/crit=已知项①，入 Task 2 清单） |
| 超时退出码 124 映射 | :131 | 无断言 | ✗→F11 |
| SIGTERM 只打直接子进程 | :105-106 | 无 | ✗→F8 |

## 2. core/config（`src/core/config.ts`，71 行）

### 2.1 职责与接口
`~/.deploy-cli/config.json` 读写与路径展开。导出：`loadConfig()`（:16，缺失自建默认）、`saveConfig()`（:54）、`expandPath()`（:60，`~` 展开+resolve）、`CONFIG_PATH`（:71）。调用方：`cli/{deploy,project,ps,nginx,status}`、v0.1.0 `lib/config`（re-export）、`lib/tunnel`。

### 2.2 执行路径走读
- **无文件**：mkdir + 写默认 + console.log 提示，返回空数组配置（:17-22）。
- **损坏 JSON**：throw 含路径错误（:25-30）；**非对象根**：throw（:31-33）；**字段非数组**：asArray throw（:45-51）；缺/null 字段=空数组（:46）。
- **projects 归一**：`normalizeProject` 补 `deployDir ?? 'deploy'`（:66-69）。
- **expandPath**：`~/x`→homedir 拼接；`~`→homedir；其余 `resolve`（:60-64）。

### 2.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 无文件创建默认配置 | :17-22 | config.test.ts:25 | ✅ |
| 损坏配置报含路径错误（非 TypeError） | :27-33 | config.test.ts:50,57 | ✅ |
| deployDir 缺省补 'deploy' | :67-69 | config.test.ts:34 | ✅ |
| expandPath 展开 ~ | :60-64 | config.test.ts:74 | ✅ |
| 字段非数组报配置错误 | :45-51 | 无单测 | ✗→F11 |
| 首建裸 console.log 不可注入 | :20 | — | ✅（已知项，Task 2#4 清单） |

## 3. core/docker（`src/core/docker.ts`，114 行）

### 3.1 职责与接口
docker shell-out 操作集。导出：`DockerApi`（:13，listContainers/logs/composeUp/composeDown/composeBuild/restart/stop/remove）、`createDocker(runner = run)`（:64）、`logsArgs`（:25，CLI 报错与执行共用同一构造）、`execFailureMessage`（:34）、`ContainerInfo`（:4）。调用方：`core/deploy`、`core/health`、`cli/{ps,logs,deploy,status}`。

### 3.2 执行路径走读
- **listContainers**：`docker ps [-a] [--filter name=] --format {{json .}}`（:66-71）→ 非零抛 `execFailureMessage`（:72-74）→ 逐行 JSON.parse（解析失败含行内容抛错，:45-52）→ 兼容 `ID`/`Id` 大小写键（:54-60）。
- **logs/compose\***：参数透传 + onLine 适配（adaptOnLine 丢 stream 标签→已知项 Task 2#3）。
- **失败信息**：命令原文 + exit 码 + stderrSummary 摘要（:34-37）。

### 3.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| listContainers 解析/大小写兼容/参数透传 | :45-79 | docker.test.ts:24,55,65 | ✅ |
| 失败信息含命令原文+stderr 摘要 | :34-37 | docker.test.ts:76,134,147,165 | ✅ |
| logsArgs 执行与报错同构造 | :25-31；logs.ts:66-68 | docker.test.ts:84,134 | ✅ |
| composeUp/composeDown/composeBuild/restart/stop/remove 透传 | :85-113 | docker.test.ts:100,114 | ✅ |
| adaptOnLine 丢 stream 标签 | :40-42 | — | ✅（已知项，Task 2#3 清单） |
| 自身不设超时（由调用方包 Runner） | :82-112 | deploy.test.ts:623（流水线侧） | ✅（CLI 直用侧缺口=**F5**） |

## 4. core/project（`src/core/project.ts`，193 行）

### 4.1 职责与接口
deploy.yaml 模型（读/校验/写）+ 注册表 + image 型 compose 生成。导出：`loadProject(dir)`（:24）、`saveProject(dir, d)`（:115）、`ProjectConfigError{field}`（:13）、`listProjects(cfg)`（:133）、`addProject(cfg, dir)`（:149）、`removeProject(cfg, name)`（:164）、`COMPOSE_MARKER`（:173）、`hasComposeMarker`（:176）、`generateCompose(d)`（:181）、`RegisteredProject`（:125）。调用方：`core/deploy`（marker/generate）、`cli/{project,deploy,nginx,status}`。

### 4.2 执行路径走读
- **loadProject**：ENOENT→「缺少 deploy.yaml」（:31-33）；读失败/解析失败含路径（:34,:41）；非对象根拒绝（:43-45）→ `validate`（:50）。
- **validate 序**：name 非空（:52）→ type 值域（:55-61）→ image/static 必填（:62-67）→ nginx.domain 非空 + ssl 值域（:68-80）→ deploy 段值域（update/build/pre/post，:83-106；**缺失/null=跳过** 保留，:82 注释口径）→ compose 型 composeFile 缺省补全（:108-110）。
- **addProject**：loadProject → 重名拒（:151-154）→ 同路径拒（:155-158）→ 追加 `{name, path: dir, deployDir:'deploy'}`（:159-160，不落盘由调用方 save）。
- **generateCompose**：仅 image 型（:182-187）→ 首行 COMPOSE_MARKER（:192）。
- **hasComposeMarker**：只看首行（:176-178，已知项②）。

### 4.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 校验错误带 field 指向、值域拼错即拒 | :50-112 | project.test.ts:116-261（14 例） | ✅ |
| 「缺失=跳过」口径（deploy.update 缺失/null 过） | :83-96 | project.test.ts:208 | ✅ |
| composeFile 缺省补全（读/写双向） | :108-110 | project.test.ts:106,419 | ✅ |
| listProjects 坏配置降级不中断 | :133-146 | project.test.ts:326 | ✅ |
| addProject 重名/同路径拒绝 | :151-158 | project.test.ts:362,384 | ✅（核心层未 resolve=已知项④，Task 2#9） |
| generateCompose 键映射（env→environment）+ marker 首行 | :188-192 | project.test.ts:288,315 | ✅（marker 信任首行=已知项②） |
| name 作为 nginx slug 的形状约束 | 无 | 无 | ✗→**F4** |
| services 字段语义 | 仅类型声明 | project.test.ts:70（只测解析） | ✗→**F10** |

## 5. core/nginx（`src/core/nginx.ts`，320 行）

### 5.1 职责与接口
站点 conf 生成/落盘/回滚/删除/证书签发。导出：`NginxSiteSpec`（:5）、`NginxApi{applySite,removeSite,listSites,requestCert}`（:14）、`createNginx(runner, paths?)`（:163）、`renderServerBlock`（:159）、`resolveNginxPaths`（:110）。调用方：`core/deploy`（nginx 步）、`core/health`（probeNginxSite）、`cli/nginx`。

### 5.2 执行路径走读
- **写盘/回滚（writeSite，:179-221）**：内容写隐藏 `.conf.new`（dotfile 不被 include 通配吸入，R7，:170-173）→ 旧 conf 备份 `.bak` → 原子改名 → sites 模式建软链（仅新建，:188-190）→ `nginx -t`：code≠0 或 Runner reject 都回滚（恢复 .bak/删新文件/拆本次软链）再抛（:193-209，R2 双通道）→ `nginx -s reload`：**失败不回滚**，保留 .bak 供人工恢复（:210-219）→ 成功清 .bak（:220）。
- **applySite（:255-265）**：ssl:'acme' 先写 HTTP 块（供 --nginx 模式签发）→ requestCert → 再写 443 块（:257-262）；其余一次写入。
- **removeSite（:267-308）**：conf 不存在即拒（:270-272）→ conf+软链摘除（保留 .bak）→ nginx -t 失败/reject 整体回滚（:280-295）→ reload 失败保留 .bak（:297-306）→ 成功清 .bak（:307）。
- **requestCert（:223-252）**：`test -x /root/.acme.sh/acme.sh` → `--issue --nginx`（RENEW_SKIP=2 视同成功，:35,:229）→ 返回 `<ACME_HOME>/<domain>/` 下路径（:232-236）；certbot `--nginx` 兜底（:238-250）；都无→报错提示安装（:251）。
- **注入面校验**：slug（`^[a-z0-9-]+$`，:24,:48-52）、domain/root/upstream/certPath 形状防 conf 注入（:26-28,:54-94）。

### 5.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| conf 命名空间恒 `deploy-cli-<slug>.conf`，slug 防穿越 | :22-24,:169,:48-52 | nginx.test.ts:212,223,264 | ✅ |
| 隐藏 .new/.bak 不被 include 通配吸入（R7） | :170-173 | nginx.test.ts:239 | ✅ |
| nginx -t 失败/reject 双通道回滚（R2） | :193-209,:280-295 | nginx.test.ts:109,160,408,425 | ✅ |
| reload 失败不回滚、保留 .bak | :214-219,:297-306 | 无单测 | ✗→F11；文案坑→**F6** |
| removeSite 与 applySite 回滚对等 | :276-307 | nginx.test.ts:281,299 | ✅ |
| ssl:'acme' 先 HTTP 后 443 两段式 | :257-262 | nginx.test.ts:177 | ✅（部分成功语义→**F7**） |
| requestCert acme 优先/certbot 兜底/缺报错 | :223-252 | nginx.test.ts:330,345,362 | ✅（路径约定→**F3**） |
| conf 注入形状校验（domain/root/upstream/cert） | :54-94 | nginx.test.ts:371,382,400 | ✅ |
| 双布局探测（sites 模式 ↔ conf.d 模式） | :110-118 | nginx.test.ts:445-456 | ✅（doctor 侧不一致→F2） |
| listSites 只列本工具 conf | :310-316 | nginx.test.ts:464 | ✅ |
| 写盘段 fs 操作纳入 try/rollback | :183-190 在 try 外 | — | ✅（已知项，Task 2#8 清单） |

## 6. core/deploy（`src/core/deploy.ts`，190 行）

### 6.1 职责与接口
部署流水线编排。导出：`runDeploy(project, opts): Promise<DeployResult>`（:79）、`buildSpec(d, noSsl)`（:35）、`StepName`（:11，update|pre|build|up|nginx|health|post）、`DeployEvent{step,status,line}`（:14）、`DeployOptions/DeployResult`。调用方：`cli/deploy`（runDeploy）、`cli/nginx`（buildSpec，re-export）。

### 6.2 执行路径走读
- **超时档**：`withTimeout` 包 Runner——长步 600s（update/pre/post/build/up/docker 子进程含 health 的 docker ps，:69,:82-84），短步 120s（nginx 步 `createNginx(withTimeout(120s))`，:70,:154）；调用方显式 timeoutMs 优先（:82）。
- **成功流**：update（仅 `deploy.update==='git-pull'`，:102-107）→ pre（逐条 `bash -c`，:109-117）→ build（static 跳过；image 无自定义 build 跳过，:122-131）→ up（static 跳过；image 型先生成 compose 再 up，:133-150）→ nginx（`applyNginx!==false` 且有 nginx 段，:152-158）→ health（healthUrl 或非 static，:160-176）→ post（:179-187）→ `{ok:true}`。
- **失败即停**：`step` 包裹 start→fn→ok；fn 抛错（含 Runner reject：spawn 失败/超时）→ fail 事件（line=失败信息）+ `{ok:false,failedStep}` 后续步绝不执行（:88-99）。
- **image 型覆盖护栏**：目标文件存在且无 marker 头→拒绝覆盖（文件不动、不调 composeUp），:138-144；带 marker→重写再 up（:145-147）。
- **health 步**：healthUrl 探测失败即 fail（:162-166）；非 static 查运行中容器，无则 fail（:168-173）。

### 6.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 步骤序 + 失败即停 | :79-189 | deploy.test.ts:157,219,253 | ✅ |
| 跳过口径（update none/缺省、static 跳 build/up、无 nginx 段、applyNginx:false） | :102,:122,:133,:152 | deploy.test.ts:284,302,319,352,377 | ✅ |
| 失败信息含命令原文+stderr 摘要（expectOk→execFailureMessage） | :56-60 | deploy.test.ts:398 | ✅ |
| image 型生成+marker 护栏 | :136-147 | deploy.test.ts:429,573,598 | ✅（marker 信任首行=已知项②） |
| post 钩子在 health 后（R10） | :179-187 | deploy.test.ts:483,531 | ✅ |
| 超时档 600s 全步挂载 | :69,:82-84 | deploy.test.ts:623 | ✅ |
| 超时档 120s（nginx 步） | :70,:154 | 无单测 | ✅（已知项③，Task 2 清单） |
| buildSpec：ssl:custom 拒、static→root、代理→upstream 必填 | :35-53 | cli/nginx.test.ts:141,58,100 | ✅ |
| deploy 侧无 --no-ssl 透传 | :155 | — | ✗→F13 |
| 「查询 600s」注释与实现 | health 步 docker ps 经 createDocker(runner)=600s | deploy.test.ts:655 | ✅ |

## 7. core/health（`src/core/health.ts`，92 行）

### 7.1 职责与接口
健康探测与容器归属。导出：`httpProbe(url, timeoutMs=5000)`（:32）、`containerBelongsToProject(containerName, projectName)`（:48）、`findProjectContainers(docker, name)`（:60）、`checkProjectHealth(project, opts)`（:82）、`HttpProbe/ProjectHealth`。调用方：`core/deploy`（health 步）、`cli/ps`（归属过滤）、`cli/status`（聚合）。

### 7.2 执行路径走读
- **httpProbe**：fetch + AbortSignal.timeout（:34）；2xx→ok；非 2xx→`{ok:false,status}`（:36）；异常→describeFetchError 摊平 cause/AggregateError 链含错误码（:13-29），TimeoutError→「timeout: 健康探测超时」（:15-17）。
- **归属判定**：全等短路（:50）→ 剥 compose 副本号 `-<数字>`（:51）→ 按 `-` 分段连续匹配（:52-56，防 `app` 误伤 `myapp`）。
- **checkProjectHealth**：容器（含已停止）+ http（有 healthUrl 才探）+ nginx conf 在位（目录不可读→undefined 降级不抛，:73-79）。

### 7.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 探测 2xx ok / 拒绝 / 超时三态 | :32-40 | health.test.ts:83,93,99 | ✅ |
| 归属精确名后过滤（子串不误伤、副本号不误配） | :48-57 | health.test.ts:115,122,130 | ✅ |
| 聚合降级（无 healthUrl→http undefined；nginx 目录缺失不抛） | :82-92 | health.test.ts:137,165 | ✅ |
| findProjectContainers all:true 硬编码 | :61 | — | ✅（结构性条目→Task 2#14 清单，ps/status 口径对齐） |

## 8. cli/（`src/cli/index.ts` + 7 命令，724 行）

### 8.1 职责与接口
`main(argv): Promise<number>`（index.ts:21）分发 doctor/ps/logs/project/nginx/deploy/status/help，返回退出码；未知命令中文报错+用法退出 1（:43-46）。各命令统一签名 `cmd(args, options?) => Promise<number>`，options 可注入 log/error/Runner/DockerApi/NginxApi/load/save/isTTY（测试接缝）。调用方：`bin.ts`。

### 8.2 执行路径走读（按命令要点）
- **doctor**（doctor.ts:41-104）：Node≥20 → docker 可用+daemon → nginx → sites-available 可写 → 证书工具（缺=仅警告不影响退出码，:93-101）；probe 统一 10s 超时（:13,:22），失败取 stderr 优先（:23）。
- **ps**（ps.ts:26-88）：--all/--project 解析；--project 查注册表（未命中退出 1）→ docker 子串预过滤 + containerBelongsToProject 后过滤（:74-78）→ TSV 输出。
- **logs**（logs.ts:20-76）：--tail 非负整数校验（:33-43）→ 逐行输出；失败信息用 logsArgs 同构造（:68）。
- **project**（project.ts:27-94）：list（表含 ERROR 列）/add（expandPath→addProject→save）/remove；坏配置/重名走 catch 干净报错。
- **nginx**（nginx.ts:32-111）：apply（buildSpec+applySite，--no-ssl 覆盖）/remove（removeSite）/list。
- **deploy**（deploy.ts:42-112）：非 TTY 必须 --yes（:77-81）→ 查注册表 → runDeploy（事件流映射 `[step] ✓/✗/命令原文`，:35-39）→ 失败退出 1 含 failedStep。
- **status**（status.ts:39-91）：全量/单项目聚合，CONTAINERS/HTTP/NGINX 三列（:29-36）。

### 8.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 退出码语义（失败 1/帮助 0/警告不影响） | 各命令 | doctor.test.ts:14,60；project.test.ts:106,151；deploy.test.ts:207,225 | ✅ |
| 输出中文、失败含命令原文+stderr 摘要 | tests/cli/ps.test.ts:120,174 系 | ps.test.ts:120,174；cli/nginx.test.ts:161 | ✅ |
| 非 TTY 部署须显式 --yes | deploy.ts:77-81 | deploy.test.ts:110,135,161 | ✅ |
| ps --project 精确归属（与 status/deploy 同口径） | ps.ts:74-78 | ps.test.ts:64 | ✅ |
| 配置损坏不裸崩（干净报错退出 1） | 各命令 try/catch | ps.test.ts:92；project.test.ts:51 | ✅ |
| doctor probe 取流偏好 + 10s 超时 | doctor.ts:22-24 | doctor.test.ts:30,49 | ✅（与 nginx 路径探测不一致→F1/F2） |
| status 单项目异常按行降级 | 无（外层 catch 全断） | — | ✅（已知项，Task 2#10 清单） |
| 子命令 -h/--help 一致性 | 部分（deploy/ps/logs/status ✓，project remove/nginx remove ✗） | project.test.ts:160（仅顶层 --help） | ✗→F9 |
| status NGINX 列断言精确值 | — | status.test.ts:88 区断言偏宽 | ✅（已知项，Task 2#11 测试修） |
| --version | 无 | 无 | ✅（已知项，Task 2#13 清单） |
| project list ERROR 列多行折叠 | 无 | — | ✅（已知项，Task 2#5 清单） |
| static 型 deploy.build 静默忽略 | deploy.ts:122 | — | ✅（已知项，Task 2#12 清单） |

## 9. bin（`src/bin.ts`，10 行 + `bin/deploy-cli.js`）

### 9.1 职责与接口
入口胶水：`bin/deploy-cli.js` → `dist/bin.js`；argv 空/`tui` → `import('./main')`（TUI 挂载，side-effect）；否则 `cli.main(argv)` → `process.exitCode`（bin.ts:1-8）。tsdown entry `['src/main.ts','src/bin.ts']`（tsdown.config.ts）。

### 9.2 执行路径走读
- 无参/`tui` → 动态 import TUI（bin.ts:4-5）；子命令 → await main → exitCode 回传（:6-7）；`export {}` 保 ESM（:10）。
- 无顶层 catch：命令内部已各自 try/catch，分发层自身异常（实现 bug）才会裸抛——可接受。

### 9.3 承诺核对表
| 承诺 | 实现 | 测试 | 结论 |
|---|---|---|---|
| 无参启动 TUI、子命令走 CLI、退出码透传 | bin.ts:1-8 | 无 bin 专属单测（由 cli 测试覆盖 main） | ✅（胶水层可接受） |
| 'tui' 分发位置与 USAGE 拆分 | bin.ts:4-5 vs index.ts:10 | — | ✗→F12 |

---

## Task 2 清单（递延修复批输入）

### A. 已知项（终审已裁，直接并入，不重复展开）
1. `stderrSummary` 匹配集缺 `emerg|alert|crit`（=计划 Task 2 #1）
2. `hasComposeMarker` 信任首行（project.ts:176-178）——建议改为「首 N 行内含 marker」或全文检索 + 冲突即拒
3. nginx SHORT 120s 档无单测（deploy.ts:70,154）——补 createNginx 注入 runner 的 timeoutMs 断言
4. `addProject` 核心层未 resolve 归一（=计划 Task 2 #9）

### B. 计划既有 14 项（`docs/superpowers/plans/2026-12-04-deploy-cli-v2-m2-audit-tui.md` Task 2，逐条照做）
#1 stderrSummary 匹配集；#2 execFailure/execFailureMessage 壳统一（结构性）；#3 adaptOnLine 丢 stream 标签；#4 loadConfig 日志可注入；#5 project list ERROR 列折叠；#6 nginx remove 参数/正则收紧（**建议并入 F4/F9**）；#7 requestCert 入参校验（**建议并入 F3 的路径核对**）；#8 writeSite 写盘段纳入 try/rollback；#9 addProject resolve；#10 status 按行降级；#11 status NGINX 列断言测试修；#12 static build 静默忽略 warn；#13 --version；#14 findProjectContainers all:true 语义（结构性）。

### C. 本报告新增「随批修」（并入 Task 2 修复批）
F1（doctor 证书探测对齐 requestCert 路径）、F2（doctor 写权限检查对齐 resolveNginxPaths + 补 sites-enabled）、F3（acme.sh 证书路径 `<domain>_ecc` 兑底或 `--install-cert` 显式落盘）、F4（name/slug 校验前移至 loadProject/project add，防部分上线）、F5（ps/status/logs docker 超时，--follow 除外）、F6（reload 失败文案区分新建/既有）、F7（acme 失败信息注明 HTTP 块已上线）、F8（超时杀进程组，低优先）、F9（project remove/nginx remove 的 -h/--help 处理，随 #6）、F11（三条补测：asArray 非数组/reload 失败/超时码 124）、F13（deploy --no-ssl 透传或 USAGE 说明，可选）。

## Task 3 输入（结构性）
- **F10** `DeployYaml.services` 字段死承诺：删字段或补「按 services 过滤 compose 服务」实现——影响 Task 3 的 `createManagedProject` 模型面，建议在设计托管目录模型时一并裁决。
- **F12** bin 入口职责（'tui' 分发/USAGE 拆分）：Task 4 扩 `--tui-next`、Task 7 切默认入口时收拢分发逻辑到单一入口层，避免三处开关（tui/--tui-next/--legacy-tui）散落。
- （Task 3 计划内自带：managedRoot/managedDir/createManagedProject 签名、labels 归属——见计划，不在本报告展开。）

## 承诺核对结论

- **接口签名**：9 单元导出面与 M1 承诺一致，未发现签名漂移。✅
- **失败语义**：ExecError 仅 spawn/超时、非零走 code、CLI 失败含命令原文+stderr 摘要——实现与测试三方一致。✅
- **超时档位**：600s/120s 落点正确（600s 有测试、120s 已知项③）；但 CLI 直用 docker 的无超时缺口（F5）使「防挂起」承诺在 ps/status/logs 不完整。⚠️
- **护栏**：conf 命名空间/隐藏备份/双通道回滚/marker 覆盖护栏——实现+测试齐全；marker 信任首行（已知项②）与 writeSite fs 段（Task 2#8）为已知敞口。✅（含已知敞口）
- **「缺失=跳过」语义**：deploy 段/healthUrl/nginx 段的跳过口径实现与测试一致。✅
- **Task 2/3 输入齐全性**：已知 4 项 + 计划 14 项 + 新增随批修 11 条已全部落到「Task 2 清单」；结构性 2 条已落到「Task 3 输入」。**结论：齐全，可 dispatch Task 2/3。**

---

## 附录：tsc 修复明细（Step 2，不改行为）

| 报错 | 修复 | 性质 |
|---|---|---|
| `src/lib/tunnel.ts(3,24)` TS7016（ssh2 无声明文件）及连带 `(32,23)/(57,8)/(57,13)` TS7006 | devDep `@types/ssh2`（官方报错提示的修法；装后 4 错全消，`src/lib/tunnel.ts` 零改动） | 纯类型 |
| `src/main.ts(2,17)` TS2307（`./App.vue` 无类型） | 新增 `src/env.d.ts`：`declare module '*.vue'` 类型占位（构建仍由 unplugin-vue/tsdown 编译，无运行时影响） | 纯类型 |
| （顺带）tsconfig `types:["node"]` 原靠 hoisted `@types/node` 侥幸通过 | devDep `@types/node` 显式钉定 | 纯类型 |
| 门禁 | `package.json` 增 `"typecheck": "tsc --noEmit"` | 门禁 |

验证：`npm run typecheck` 0 错；`npx vitest run` 143 绿（修复前后一致）；`npm run build` 通过。
