# Git 使用指南（星海陪伴终端项目专用）

> 本项目已于 2026-10 初始化 git 仓库并推送到 GitHub：
> 远程仓库 `origin` → https://github.com/nevadasnow/xinghang-agint
> 提交身份：`nevadasnow <2693781365@qq.com>`

---

## 一、先理解核心概念（3 个区域 + 1 条流水线）

```
工作区（你正在编辑的文件夹）
   │   git add
   ▼
暂存区（待提交清单，相当于"打包前先点菜"）
   │   git commit
   ▼
仓库（.git 里的历史记录，每一条都是永久快照）
```

- **工作区**：你看到的、正在改的文件
- **暂存区**：`git add` 后文件进入这里，表示"我打算把这些改动提交"
- **仓库**：`git commit` 把暂存区内容拍成一张永久快照，存进历史

一句话记忆：**改文件 → add 进清单 → commit 拍快照 → push 上传**。

---

## 二、日常循环（每天就这几条）

```bash
# 1. 动手前：看看现在是什么状态（最安全的一步）
git status

# 2. 看改了什么（具体差异）
git diff                # 未暂存的改动
git diff --cached       # 已暂存的改动

# 3. 把改动放进暂存区
git add -A              # 全部改动（新增/修改/删除都算）
# 或只加某些文件：git add src/main/index.ts

# 4. 拍快照（写清楚这轮干了啥）
git commit -m "feat: 高危操作执行前确认"

# 5. 上传到 GitHub
git push

# 6. 拉取远程最新（别人改了或换机器后）
git pull
```

---

## 三、查看历史

```bash
git log --oneline              # 简洁历史（一行一条）
git log --oneline -10          # 只看最近 10 条
git log --oneline --graph      # 带分支图
git show <commit-hash>         # 看某次提交改了啥
git log --follow -p <文件名>    # 追踪某个文件的历史
```

---

## 四、常用命令速查（按场景）

### 仓库与远程
| 命令 | 作用 |
|---|---|
| `git init` | 把当前文件夹变成 git 仓库（本项目已做过） |
| `git clone <地址>` | 把远程仓库整个克隆到本地 |
| `git remote -v` | 查看远程仓库地址 |
| `git remote add origin <地址>` | 添加远程仓库 |
| `git push` | 上传本地提交到远程 |
| `git pull` | 拉取远程更新并合并到本地 |
| `git fetch` | 只下载远程记录，不合并（先看看再决定） |

### 撤销与后悔药
| 命令 | 作用 |
|---|---|
| `git checkout -- <文件>` | 丢弃某个文件**未暂存**的改动（回到上次提交的样子） |
| `git restore --staged <文件>` | 把已暂存的文件撤出暂存区（不改内容） |
| `git reset --soft HEAD~1` | 撤销最近一次提交，改动保留在暂存区 |
| `git reset HEAD~1` | 撤销最近一次提交，改动保留在工作区（**常用**） |
| `git commit --amend` | 修改最近一次提交的信息 / 补漏（没推送过时用） |
| `git stash` | 把当前改动暂时藏起来（急着切分支时用） |
| `git stash pop` | 把藏起来的改动取回来 |
| `git stash list` | 查看藏起来的东西 |

### 分支
| 命令 | 作用 |
|---|---|
| `git branch` | 查看所有分支（`*` 标当前分支） |
| `git branch <名字>` | 新建分支 |
| `git switch <名字>` | 切换分支 |
| `git switch -c <名字>` | 新建并切换 |
| `git merge <分支名>` | 把某个分支合并进当前分支 |
| `git branch -d <名字>` | 删除已合并的分支 |

### 提交规范建议
- 信息开头用动词 + 范围：`feat:`（新功能）、`fix:`（修 bug）、`refactor:`（重构）、`chore:`（杂务）、`docs:`（文档）
- 例：`feat: 设置页增加用量统计图表`、`fix: 修复时间前缀混进回复`

---

## 五、本项目注意事项

### .gitignore 已排除（不入库）的大件
- `IndexTTSRuntime/` —— 7GB 本地 TTS 引擎（模型权重）
- `node_modules/` —— 依赖（`npm install` 可重建）
- `out/`、`release/`、`dist/` —— 构建/打包产物
- `背景音乐/`、`素材库/`、`*.mp4` —— 你的个人资产

> 想改就编辑根目录的 `.gitignore`。注意：**已经被 git 跟踪的文件，改 .gitignore 不会自动生效**，需先 `git rm --cached <文件>` 解除跟踪。

### 项目数据不在仓库里
- 应用配置/会话存档/语音缓存存在 `C:\Users\snow\AppData\Roaming\shorekeeper-agent-dev\`，不在项目内，**不会被 git 备份**。要备份这些需另外处理（如复制到网盘）。

### 常见报错应对
| 报错 | 原因 | 处理 |
|---|---|---|
| `! [rejected] ... (fetch first)` | 远程有本地没有的提交 | 先 `git pull` 再 `git push` |
| `fatal: Not a git repository` | 不在仓库目录里 | `cd` 到项目根目录再执行 |
| `Please tell me who you are` | 没配身份 | `git config user.name "名字"` + `git config user.email "邮箱"` |
| `Updates were rejected`（强制更新提示） | 双方历史分叉 | 正常协作不要用 force；确定要覆盖才 `git push --force` |

---

## 六、快速排障流程

1. **改崩了想回退**：先 `git status` 看是"未暂存"还是"已提交"
   - 未暂存 → `git checkout -- <文件>`
   - 已提交但想回到上一版 → `git reset HEAD~1`（保留改动）或 `git log --oneline` 找到目标提交后 `git checkout <hash> -- <文件>`
2. **push 被拒**：`git pull` → 解决冲突（冲突文件里 `<<<<<<<` / `=======` / `>>>>>>>` 标记之间选保留内容）→ `git add` → `git commit` → `git push`
3. **推错了东西**：还没推 → 改/撤提交即可；已推 → `git revert <hash>` 生成一次反向提交（比 force 安全）

---

## 七、给本项目推荐的提交节奏

每完成一个**独立功能**就提交一次，例如：
- 加了一个角色 → `feat: 接入银狼角色`
- 修了一个 bug → `fix: 修复自动朗读切换不生效`
- 改了 UI → `style: 设置页开关美化`

这样任何一次改坏都能精准回退到"改之前"，而不需要重做整个项目。**这是 git 最大的价值：让每一次改动都可追溯、可回退。**
