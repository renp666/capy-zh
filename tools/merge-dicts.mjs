#!/usr/bin/env node
// Merge the two MIT-licensed Capy dictionaries into dict/zh-CN.json.
//
//   node tools/merge-dicts.mjs [--ezr-dir <dir>] [--hans-dir <dir>]
//
// Sources (vendored under dict/sources/ for reproducible builds):
//   electron-zh-runtime  MIT  https://github.com/momozhiren/electron-zh-runtime
//   Capy-Hans            MIT  https://github.com/gesl990/Capy-Hans
//
// Rules:
//   1. Normalise keys (collapse whitespace, trim); drop empty/identity entries.
//   2. Union both dictionaries. On conflicts score each candidate:
//      glossary adherence, known bad synonyms/phrases, then prefer ezr on ties.
//   3. Apply deterministic term normalisation (e.g. 型号 -> 模型, 您 -> 你) and
//      curated overrides for high-frequency UI copy.
//   4. Drop entries that still look like machine-translation garbage or
//      translated model names; record them in dict/rejected.json.
//   5. Merge rules: ezr rules first, then Capy-Hans rules that can be expressed
//      as pure regex templates (function-only rules are listed as skipped).
//
// Outputs: dict/zh-CN.json, dict/conflicts.json, dict/rejected.json,
//          dict/merge-report.json, dict/LICENSE-NOTICE.md
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const arg = (name, fallback) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};
const EZR_DIR = path.resolve(arg("--ezr-dir", path.join(ROOT, "dict/sources/electron-zh-runtime")));
const HANS_DIR = path.resolve(arg("--hans-dir", path.join(ROOT, "dict/sources/Capy-Hans")));
const EXTRA_FILE = path.resolve(arg("--extra", path.join(ROOT, "dict/extra.json")));
const DICT_VERSION = "2026.12.25";

const norm = (s) => String(s).replace(/\s+/g, " ").trim();
const readJson = (file) => JSON.parse(fs.readFileSync(file, "utf8"));

// ---------------------------------------------------------------------------
// Glossary (approved plan): Thread->线程, Captain->队长, Drive->云盘,
// Subagent->子代理, Automation->自动化, Worktree->工作树. PR / commit / CI /
// model names stay in English.
// ---------------------------------------------------------------------------
const GLOSSARY = {
  Thread: "线程",
  Captain: "队长",
  Drive: "云盘",
  Subagent: "子代理",
  Automation: "自动化",
  Worktree: "工作树",
  Agent: "智能体",
  Issue: "议题",
  "Pull request": "拉取请求",
  Skill: "技能",
  Plugin: "插件",
  Device: "设备",
  Machine: "机器",
  Crew: "团队",
  Session: "会话",
  Token: "令牌",
  Credit: "点数",
  Review: "评审",
  Repository: "代码仓库",
  Project: "项目",
  Workspace: "工作区",
  Model: "模型",
  Branch: "分支",
};

const BAD_SYNONYMS = {
  Thread: ["对话"],
  Captain: ["船长"],
  Drive: ["云端硬盘"],
  Subagent: ["子智能体"],
  Agent: ["代理"],
  Issue: ["问题"],
  Model: ["型号", "模特"],
  Branch: ["基地支部", "支部"],
  Crew: ["船员", "剧组"],
  Credit: ["信用", "积分"],
  Workspace: ["工作空间"],
  Machine: ["云机", "唤醒机"],
  Review: ["审查", "审核"],
  Token: ["标头"],
  Secret: ["客户秘密"],
  Shortcut: ["快捷方式"],
};

const BAD_PHRASES = [
  "基地支部",
  "模特",
  "型号",
  "开放式外观",
  "开放式机器",
  "客户秘密",
  "唤醒机",
  "船员",
  "剧组",
  "标头",
  "信用",
  "工作空间",
  "云端硬盘",
  "子智能体",
  "审查",
  "审核",
  "云机",
  "装载模型",
  "分支被推",
  "评论主题",
  "开放问题",
  "快捷方式",
  "阅读和通知",
  "卡皮",
  "卡比",
  "亚搏",
  "克劳德",
  "双子座",
  "闪存",
  "橄榄干草",
  "马特·里德",
  "模态令牌",
  "纸质账户",
  "上一场比赛",
  "津贴",
  "按键错误",
  "线性",
  "码头",
  "档案馆",
  "驱动模式",
  "工作树基地",
  "破折号",
  "组密钥",
  "主体指针",
  "积分",
  "报价",
  "仪表板",
  "帐户",
  "存储库",
  "私人",
  "共享主机",
  "分裂",
  "修剪",
  "死堆叠",
  "存储该对话",
];

// Curated overrides for high-frequency UI copy and known bad machine output.
// Applied after normalisation; keys not present in either source are added.
const OVERRIDES = {
  // Navigation / settings
  General: "通用",
  Referrals: "推荐奖励",
  "Cloud credentials": "云端凭据",
  "Projects & setup": "项目与初始化",
  "Identity & access": "身份与权限",
  "Issue states": "议题状态",
  "Agent config": "智能体配置",
  Agent: "智能体",
  "Agent access": "智能体访问权限",
  "Agent hours": "智能体时长",
  "Agent hours by weekday and hour": "按星期与小时统计的智能体时长",
  "Agent settings": "智能体设置",
  "No agent time in selected period": "所选时间段内没有智能体用时",
  "iOS and Android cloud devices for the agent": "供智能体使用的 iOS 与 Android 云设备",
  "Design files the agent can read and edit, shown live in the thread": "智能体可读取和编辑的设计文件，在线程中实时显示",
  Review: "评审",
  "Review actions": "评审操作",
  "Review comment created": "评审评论已创建",
  "Review submitted": "评审已提交",
  "Review thread changed": "评审讨论已变更",
  "Review tier mode": "评审等级模式",
  "Review repositories": "评审代码仓库",
  "Dismiss review": "驳回评审",
  "Auto review": "自动评审",
  "Add review summary": "添加评审摘要",
  "Automatic review defaults for this organization": "该组织的自动评审默认设置",
  "Capy review findings": "Capy 评审结果",
  "GitHub refused the review": "GitHub 拒绝了评审",
  "Each on its own branch, ready for review": "每个都在自己的分支上，可进行评审",
  "Does not start a review or approve the pull request": "不会开始评审或批准拉取请求",
  "Model connections and pull request reviews": "模型连接与拉取请求评审",
  "Plugins and guided review": "插件与引导式评审",
  "No repositories are reviewed yet": "尚未评审任何代码仓库",
  "Turn it on in Settings → Review": "在“设置”→“评审”中开启",
  "Start your first review here": "在这里开始你的第一次评审",
  "Loading review tiers": "正在加载评审等级",
  "Choose the review tier for each pull request; higher tiers cost more per round": "为每个拉取请求选择评审等级；等级越高每轮消耗越多",
  "Capy auto routes review for you": "Capy 会自动为你分配评审等级",
  "Free runs locally with your subscriptions and keys, includes 100 review credits a month": "免费套餐在你的本机使用订阅和密钥运行，每月包含 100 个评审点数",
  "No review bots": "没有评审机器人",
  "Review pull requests in chapters with summaries linked to the changed files": "按章节评审拉取请求，摘要会关联到改动的文件",
  "Ready for review": "可评审",
  "Open pull request": "打开拉取请求",
  "Generate pull request guides": "生成拉取请求指南",
  "Show pull request guide": "显示拉取请求指南",
  "Pull request page open": "拉取请求页面打开时",
  "Pull request, Pulls row, or thread shown, not typing": "显示拉取请求、Pulls 列表行或线程，且未在输入",
  "When Capy finishes reviewing a pull request you authored": "Capy 完成对你发起的拉取请求的评审时",
  "Could not load this pull request": "无法加载这个拉取请求",
  "Drafts stay unpublished until you ask for a ready pull request": "草稿在你要求转为可评审之前不会发布",
  "Files matching these patterns are not reviewed; a pull request that only touches them is skipped": "匹配这些模式的文件不会被评审；只改动这些文件的拉取请求会被跳过",
  "Pinned threads and threads with an open pull request are kept": "置顶线程以及有未关闭拉取请求的线程会保留",
  "Open PR links in": "拉取请求链接打开位置",
  "Open preview links in": "预览链接打开位置",
  "Open external links in": "外部链接打开位置",
  "Open files in": "文件打开位置",
  "Where pull request references in chats and issues open": "对话和议题中的拉取请求引用在哪里打开",
  "Choose which pages show in the sidebar": "选择侧边栏中显示哪些页面",
  "Switch to existing tab": "切换到已有标签页",
  "Focus the existing tab of a thread, issue, or pull request when you open it again": "再次打开线程、议题或拉取请求时，切换到已存在的标签页",
  "List pages like Issues and Pull requests above Captains and threads": "将议题、拉取请求等页面排在队长和线程上方",
  "Open issue": "打开议题",
  "Issue not found": "找不到该议题",
  "Issue comment created": "议题评论已创建",
  "Issue or new issue focused, not typing or selecting text": "议题或新建议题获得焦点，且未输入或选中文字时",
  "Issue prefix": "议题前缀",
  "New issue": "新建议题",
  "Next issue that needs you": "下一个需要你处理的议题",
  "The states every issue in this organization moves through, and the labels that tag them": "本组织每个议题会经历的状态，以及标记它们的标签",
  "Up to 8 letters before each issue number, blank for the default": "每个议题编号前的字母，最多 8 个；留空则用默认值",
  "Add one here, or create one from an issue's label picker": "在此添加，或在议题的标签选择器中创建",
  "Open issue or new issue focused": "议题或新建议题获得焦点",
  // Threads / Captains / Crew
  Thread: "线程",
  Threads: "线程",
  "New thread": "新建线程",
  "Archive thread": "归档线程",
  "Copy thread link": "复制线程链接",
  "Delete thread": "删除线程",
  "Every thread in the organization": "组织内的所有线程",
  "Ask each thread": "询问每个线程",
  "Ask in each thread": "在每个线程中询问",
  "Ask to sign in when a thread needs it": "线程需要时再请求登录",
  "Composer or thread body focused": "输入框或线程正文聚焦时",
  "Thread pane": "线程面板",
  "Capy links like pull requests stay in the app; outside a thread, the system browser opens": "拉取请求等 Capy 链接在应用内打开；线程之外则用系统浏览器",
  "Runs a crew of threads for you": "为你管理一组线程",
  "Joined the crew of": "已加入团队：",
  "Left the crew of": "离开了团队",
  "Remove from crew": "从团队中移除",
  "Hand work to a Captain and its crew": "把工作交给队长及其团队",
  "Captain": "队长",
  "Captains": "队长",
  "New Captain": "新建队长",
  "Add Captain": "添加队长",
  "Captain only": "仅队长",
  "Captain options": "队长选项",
  "Captain settings": "队长设置",
  "Captain thread open, outside dialogs": "队长线程已打开，且不在对话框中时",
  "Next unread Captain or thread": "下一个未读队长或线程",
  "Preselected when you start a thread or Captain": "创建线程或队长时默认选中",
  "When you write in a thread or Captain you are not subscribed to": "在你未订阅的线程或队长中发言时",
  "Crew usage unavailable": "团队用量不可用",
  "Captain crew threads": "队长团队线程",
  "Includes each Captain's crew threads": "包括每个队长的团队线程",
  "Add it to a Captain's crew to have another Captain own the work": "将其添加到队长的团队中，让另一位队长负责该工作",
  "Archive instead keeps the history and the crew": "归档则会保留历史和团队",
  "Pending reports from the crew are dropped with it": "团队待处理的报告也会随之丢弃",
  // Drive
  "Copy to Drive": "复制到云盘",
  "Drive is full": "云盘已满",
  "Drive unavailable": "云盘不可用",
  "Open in Drive": "在云盘中打开",
  "Skills in Drive": "云盘中的技能",
  "Your drive": "你的云盘",
  "Go to Drive": "前往云盘",
  "Drive mode on cloud machines": "云机器上的云盘模式",
  "Save a copy to My Drive without changing the machine file": "将副本保存到“我的云盘”而不更改机器文件",
  "Explore, Themes, and Drive files": "探索、主题和云盘文件",
  "Issues board, Drive editing, and a faster Capy": "议题板、云盘编辑和更快的 Capy",
  "Copy to Drive needs a complete read of this file": "复制到云盘需要完整读取此文件",
  "Copy your changes to Drive or reconnect before saving": "将更改复制到云盘或在保存前重新连接",
  // Models / agents
  "Loading model": "正在加载模型",
  "Pick another model": "选择其他模型",
  "The model declined to respond": "模型拒绝回应",
  "The thread stays there unless you pick another model": "除非你选择其他模型，否则线程会保持在那里",
  "Threads can run on any model your organization allows": "线程可以使用组织允许的任何模型",
  "Use a different model": "换一个模型",
  "Used when nobody picks a model": "没有指定模型时使用",
  "Switch to a free model": "切换到免费模型",
  "Model ID": "模型 ID",
  "Model default": "模型默认",
  "Model limits": "模型限制",
  "No model matches": "没有匹配的模型",
  "Change model": "更改模型",
  "Choose a Capy model": "选择 Capy 模型",
  "Find model": "查找模型",
  "Keeps up as new models ship": "跟上新模型的发布",
  "For each model, a thread runs on the first subscription or key below that serves it": "对每个模型，线程会使用下方第一个支持它的订阅或密钥",
  "Threads move between subscriptions that serve the same model, keeping each thread on one while its cache is warm": "线程会在支持同一模型的订阅之间切换，缓存仍热时保持不换",
  "Threads you own run on these first, in this order. Limits show what is left.": "你自己的线程按此顺序优先使用这些连接，限额显示剩余量。",
  "With their messages, for Capy to store and a model provider to summarize": "连同消息内容一起上传，供 Capy 存储并由模型提供方生成摘要",
  "What a thread does when the subscription or key serving its model is out of usage": "当为线程提供模型的订阅或密钥用尽时，线程会怎么做",
  "What a thread does when the plan's included usage or the credit balance runs out": "当套餐内含用量或点数余额用尽时，线程会怎么做",
  "Threads switch to Particle-1 with no usage charge; cloud machine time still uses credits or plan hours": "线程会切换到 Particle-1 且不产生模型费用；云机器时间仍占用点数或套餐时长",
  "How many subagents may run at once across a thread's whole tree": "一个线程整棵子代理树中同时运行的上限",
  "Nested subagent depth": "子代理嵌套深度",
  "Subagents and the full GPT-6 context on Codex": "子代理与 Codex 上的完整 GPT-6 上下文",
  "Also switch active descendant subagents (up to 250 per call) to the target model. Defaults to false.": "还会将活动的后代子代理（每次调用最多 250 个）切换到目标模型。默认为 false。",
  "The sending thread's or subagent's id, the same id the threads and subagents endpoints take.": "发送方线程或子代理的 ID，与 threads 和 subagents 端点使用的 ID 相同。",
  "This thread or subagent alone, without its subagents.": "仅该线程或子代理本身，不包含其子代理。",
  "Project access": "项目访问权限",
  "Project filter": "按项目筛选",
  "Available in every project, or only in one": "在所有项目可用，或仅限一个项目",
  "Manage projects, setup, snapshots, and environment variables, or create new projects from repositories": "管理项目、初始化、快照和环境变量，或从代码仓库创建新项目",
  "Repository": "代码仓库",
  "Repositories": "代码仓库",
  "Repository settings": "代码仓库设置",
  "Base branch": "基础分支",
  "Branch pushed": "分支已推送",
  "Client secret": "客户端密钥",
  "Modal token secret": "Modal 令牌密钥",
  "Modal token ID": "Modal 令牌 ID",
  "Modal tokens": "Modal 令牌",
  "Modal workspace": "Modal 工作区",
  "Billed to your Modal workspace": "向你的 Modal 工作区计费",
  "Could not load Modal credentials": "无法加载 Modal 凭据",
  "Remove Modal credentials?": "删除 Modal 凭据？",
  "Run GPU and Windows VMs on your Modal workspace": "在你的 Modal 工作区运行 GPU 与 Windows 虚拟机",
  "Linear workspace": "Linear 工作区",
  "Linear team UUID": "Linear 团队 UUID",
  "Restricted Linear team": "受限 Linear 团队",
  "GitLab access token": "GitLab 访问令牌",
  "Personal Paper account": "个人 Paper 账户",
  "A dock runs this organization's threads in containers on a host you control": "Dock 在你控制的主机上用容器运行该组织的线程",
  "Add a dock": "添加 Dock",
  "Worktree base": "工作树基准",
  "Base URL and headers": "基础 URL 和请求头",
  "Header names use letters, digits, and dashes": "请求头名称只能使用字母、数字和连字符",
  "Authorization credential header": "授权凭据请求头",
  "A body pointer or request header whose value must equal the expected text.": "正文指针或请求头，其值必须等于预期文本。",
  "One body pointer or request header whose value becomes part of the group key.": "一个正文指针或请求头，其值会成为组键的一部分。",
  "A token Capy sends as a header on every request": "Capy 在每次请求中以请求头发送的令牌",
  // Credits / billing
  "Credit sources": "点数来源",
  "Credit offers": "点数优惠",
  "No credit limit on this organization": "该组织没有点数上限",
  "Credits on the way": "点数即将到账",
  "Credits added": "点数已添加",
  "Not enough credits": "点数不足",
  "Add credits to buy machine time": "添加点数以购买机器时长",
  "Cloud machines need credits or a plan": "云机器需要点数或套餐",
  "Choose a plan or purchase credits to run cloud machines": "选择套餐或购买点数以运行云机器",
  "Daily allowance used": "每日额度已用完",
  "10 qualified referrals permanently unlock 1% of referred customers' subscription and credit-purchase cash collected": "累计 10 个有效推荐后，永久解锁被推荐客户订阅与点数购买实付金额的 1%",
  "Capy credits": "Capy 点数",
  // Machines / devices
  "Machine filter": "按机器筛选",
  "Machine is asleep": "机器处于休眠",
  "Machine reconnected": "机器已重新连接",
  "Wake machine": "唤醒机器",
  "Waking machine": "正在唤醒机器",
  "Cloud machine couldn't start": "云机器无法启动",
  "Shares primary machine": "共享主机器",
  "This device": "这台设备",
  "This device only": "仅这台设备",
  "This machine": "这台机器",
  "Start at login": "登录时启动",
  "Start Capy when you sign in": "登录系统时自动启动 Capy",
  "System default": "跟随系统",
  "Desktop app": "桌面应用",
  "Desktop app applies to this device only, link your Slack account to get direct messages": "桌面应用仅对这台设备生效；关联 Slack 账号可接收私信通知",
  "How loud the completion sound plays on this device": "这台设备上提示音的音量",
  "Ring this device the way a finished thread would": "按线程完成时的方式在这台设备上响一次",
  "Let Capy move threads between this device and the cloud": "允许 Capy 在本机与云端之间迁移线程",
  "How a device thread's workspace moves between this device and the cloud": "设备上的线程工作区如何在本机与云端之间迁移",
  "Synced to every device you sign in on": "同步到你登录的每一台设备",
  "Used for voice input on this device": "本机语音输入使用的麦克风",
  "Capy moved the workspace to cloud": "Capy 已把工作区迁移到云端",
  // Misc UI
  Back: "返回",
  "New tab": "新建标签页",
  Steer: "引导",
  Interrupt: "中断",
  "Last used": "最近使用",
  "Ask anything": "问点什么",
  "No project": "无项目",
  "Enter behavior": "回车键行为",
  "What pressing ⌘/Ctrl+Enter does mid-run": "运行中按 ⌘/Ctrl+Enter 的行为",
  "What pressing ⌥/Alt+Enter does mid-run": "运行中按 ⌥/Alt+Enter 的行为",
  "What pressing Enter does mid-run; Newline keeps ⌘/Ctrl+Enter and ⌥/Alt+Enter sends": "运行中按回车的行为；选择「换行」时，⌘/Ctrl+Enter 发送、⌥/Alt+Enter 换行",
  "Run limit": "运行上限",
  "Workflow run completed": "工作流运行完成",
  "Capy sees each name and description, and opens a skill when a task matches": "Capy 会读取每个名称和描述，任务匹配时加载对应技能",
  "Automate this skill": "把这个技能变成自动化",
  "Automation not found": "找不到该自动化",
  "Non-human identities for automation and integrations": "用于自动化和集成的非人类身份",
  "Read and notifications": "已读与通知",
  "Search shortcuts": "搜索快捷键",
  "Slack shortcuts": "Slack 快捷键",
  "Open Appearance": "打开外观设置",
  "Save a custom theme in Appearance to publish it": "在外观设置中保存自定义主题后即可发布",
  "Preview completion sound": "试听完成提示音",
  "Browser preview or its annotation stage focused": "浏览器预览或其标注区域聚焦时",
  "Image preview focused": "图片预览聚焦时",
  "Where a preview link opens on a plain click; modifier clicks always use the system browser": "直接点击预览链接时在哪里打开；按住修饰键点击始终使用系统浏览器",
  "Open dashboard": "打开仪表盘",
  "Open Machines M": "打开机器 M",
  "Previous match": "上一个匹配项",
  "Split down": "向下拆分",
  "Set up": "开始设置",
  "Setting up": "正在设置",
  "Private projects": "私有项目",
  "Ship your first PR": "提交你的第一个 PR",
  "Your offer is waiting": "你的优惠正在等待",
  "Key error": "密钥错误",
  "Capy lists your repositories and opens pull requests as you": "Capy 以你的身份列出代码仓库并创建拉取请求",
  "Capy clones, pushes, and opens pull requests as you": "Capy 以你的身份克隆、推送并创建拉取请求",
  "Slack default model": "Slack 默认模型",
  "Slack app token": "Slack 应用令牌",
  "3D model": "3D 模型",
  "PDF document": "PDF 文档",
  "Linear project ids to match.": "要匹配的 Linear 项目 ID。",
  "Linear team ids or keys to match.": "要匹配的 Linear 团队 ID 或键。",
  "Linear workspace ids to match.": "要匹配的 Linear 工作区 ID。",
  "A client id you registered with the server yourself": "你自己在服务器上注册的客户端 ID",
  "A computer that enforces signed grants runs a thread only when one of your own devices signed for it": "强制签名授权的计算机仅在你自己的一台设备签名后才运行线程",
  "A name you'll recognize when you sign in or remove it": "登录或移除时你能认出的名称",
  "Accept an invitation or join with your work email": "接受邀请或使用工作邮箱加入",
  "Add Capy to your Home Screen": "将 Capy 添加到主屏幕",
  "Add Capy to your workspace": "将 Capy 添加到你的工作区",
  "Added by you": "由你添加",
  "Account suspended": "账户已暂停",
  "Capy can't confirm your sign-in": "Capy 无法确认你的登录",
  "Connect your own account": "连接你自己的账户",
  "Added for everyone, each member connects their own account": "为所有人添加，每个成员连接自己的账户",
  "Turn on two-step verification": "开启两步验证",
  "Use your browser instead": "请改用你的浏览器",
  "Sign out, then sign in with SSO to reconnect": "退出登录，然后使用 SSO 登录以重新连接",
  "Start again": "重新开始",
  "Switch at renewal": "续订时切换",
  "Revoke invitation": "撤销邀请",
  "Rotate right": "向右旋转",
  "Remove from library": "从库中删除",
  "Keep on disk": "保留在磁盘上",
  "Manual only": "仅手动",
  "Low and above": "低及以上",
  "Not checked": "未检查",
  "Not started": "未开始",
  "Offline, signed out": "离线，已退出",
  "Payment method needed": "需要付款方式",
  "Pull request not synced yet": "拉取请求尚未同步",
  "No devices": "没有设备",
  "No devices match": "没有设备匹配",
  "No members match": "没有匹配的成员",
  "No memories yet": "还没有记忆",
  "No matching repositories": "无匹配的代码仓库",
  "No threads yet": "暂无线程",
  "No commands yet. Add them in project settings or ask Capy.": "还没有命令。请在项目设置中添加，或询问 Capy。",
  "No Capy callbacks until GitHub connects": "在 GitHub 连接之前不会有 Capy 回调",
  "No thread started, no credits spent": "没有启动线程，没有花费点数",
  "Imported before, with new activity since": "之前导入过，此后有新活动",
  "Input tokens served from cache": "从缓存提供的输入令牌",
  "Descriptions must fit in 4,096 bytes": "描述不能超过 4,096 字节",
  "Duplicate": "重复",
  "Compact": "紧凑",
  "Generating guide": "生成指南",
  "GitHub is connected": "GitHub 已连接",
  "Loading branches": "加载分支",
  "Loading goals": "加载目标",
  "Loading issue states": "正在加载议题状态",
  "Retry loading threads": "重试加载线程",
  "Scanning worktrees": "扫描工作树",
  "Other worktrees": "其他工作树",
  "Thread previews by project, and two-step sign-in on desktop": "按项目进行线程预览，并在桌面上进行两步登录",
  "Threads in one project can use it": "一个项目中的线程可以使用它",
  "Token efficiency and one Needs you card": "令牌效率与一张「需要你」卡片",
  "Store for this thread": "存储该线程",
  "Submitting again adds a new version": "再次提交会添加新版本",
  "The app beneath the cover": "封面下的应用",
  "Wait until the terminal has received no output for this many milliseconds.": "等待终端在这么多毫秒内没有输出。",
  "When a connection hits its limit, it switches to credits without asking": "当连接达到上限时，会自动切换到点数",
  "Workspace move to cloud fails after restore": "恢复后工作区移至云端失败",
  "Set up a shared workspace for your team": "为你的团队设置共享工作区",
  "Start a workspace for your team and projects": "为你的团队和项目创建一个工作区",
  "Who is this workspace for?": "这个工作区适合谁？",
  "Your organization is ready to build": "你的组织已准备好开始构建",
  "They will appear on your organization's balance shortly": "它们很快会出现在你的组织余额中",
  "The provider rejected this key": "提供方拒绝了这个密钥",
  "Resets at": "重置时间",
  "Open ChatGPT security settings": "打开 ChatGPT 安全设置",
  "Open in Slack": "在 Slack 中打开",
  "Sign in with Face ID, Touch ID, Windows Hello or a security key, and with two-step verification on, a passkey also works as the second step": "使用面容 ID、触控 ID、Windows Hello 或安全密钥登录；开启两步验证后，通行密钥也可作为第二步",
  "Capy Pro": "Capy 专业版",
  "Capy Team": "Capy 团队版",
  "Capy Enterprise": "Capy 企业版",
  "Capy Free": "Capy 免费版",
  Memory: "记忆",
  Done: "完成",
  Desktop: "桌面端",
  Keybinding: "按键绑定",
  "Blocked by": "被以下阻塞",
  "Back to opening tab": "回到来源标签页",
  "Base URL": "基础 URL",
  "Copy URL": "复制链接",
  "Copy discovery URL": "复制发现 URL",
  "Copy issuer URL": "复制签发方 URL",
  "Copy JWKS URL": "复制 JWKS URL",
  "Copy tab URL": "复制标签页链接",
  "Discovery URL": "发现 URL",
  "Issuer URL": "签发方 URL",
  "Available to": "可用范围",
  "By cost": "按费用",
  Cloud: "云端",
  Clouds: "云平台",
  "Created by": "创建者",
  "Custom sound": "自定义提示音",
  "Disconnect account": "断开账号连接",
  Filters: "筛选器",
  Flex: "弹性",
  "Last activity": "最近活动",
  "Leave a comment": "发表评论",
  "Machines and phones": "机器与手机",
  "No default": "无默认值",
  "No assignee": "无负责人",
  "Change assignees": "更改负责人",
  "Issues detected": "检测到问题",
  "Lowest cost, flags only high-confidence issues": "成本最低，仅标记高可信度问题",
  "Sentry issue investigation": "Sentry 问题调查",
  "e.g. Triage the new Sentry issue, find the root cause, and open a pull request with a fix": "例如对新的 Sentry 问题进行分诊，找到根本原因，并创建包含修复的拉取请求",
  "Investigate new or regressed Sentry issues and prepare verified fixes": "调查新的或回归的 Sentry 问题并准备经过验证的修复",
  "The key of the Linear issue this thread is linked to (PIC-41).": "该线程所链接的 Linear 议题的键（PIC-41）。",
  "Used when the issue's team has no route": "当该议题的团队没有路由时使用",
  "Linear issue to PR": "Linear 议题转 PR",
  "New issue in": "在以下位置新建议题",
  "No open issues": "没有未关闭的议题",
  "An agent that moves an issue here has to ask the person what it needs": "将议题移到此处的智能体必须询问对方需要什么",
  "Priority edits are unavailable for this issue": "此议题无法编辑优先级",
  "Turn implementation-ready Linear issues into scoped pull requests": "将可实施的 Linear 议题转化为范围明确的拉取请求",
  "Issue code like CAP-12": "类似 CAP-12 的议题编号",
  "Issue sync": "议题同步",
  "The label comes off every issue that has it": "带有该标签的每个议题都会移除该标签",
};

// High-frequency UI strings missing from both MIT sources (from the 0.13.2
// renderer candidate scan). Only added when the key is not already present.
const EXTRA = {
  Success: "成功",
  App: "应用",
  Suspend: "暂停",
  Info: "信息",
  Plugin: "插件",
  Decode: "解码",
  "Invalid Date": "无效日期",
  Option: "选项",
  Result: "结果",
  Show: "显示",
  Transform: "转换",
  "Capy's response": "Capy 的回复",
  Pull: "拉取",
  "Desktop menu": "桌面菜单",
  "Desktop tray": "桌面托盘",
  Initialize: "初始化",
  Monthly: "每月",
  "No grouping": "不分组",
  Sync: "同步",
  Timeout: "超时",
  Weekly: "每周",
  Debug: "调试",
  "Everyone in organization": "组织内所有人",
  "No error returned": "未返回错误",
  Pause: "暂停",
  "Shared file": "共享文件",
  Account: "账户",
  Build: "构建",
  Clone: "克隆",
  "Command menu": "命令菜单",
  Credits: "点数",
  "Draggable item": "可拖动项",
  Flags: "功能开关",
  "Follow-up review tier": "后续评审等级",
  Images: "图片",
  "Key list entry": "密钥列表项",
  "Machine is unreachable": "机器无法访问",
  "Missing key": "缺少密钥",
  "Next page": "下一页",
  "Pressing a key": "按键",
  "Previous page": "上一页",
  Provider: "提供商",
  Report: "报告",
  Rule: "规则",
  Subagent: "子代理",
  Triggers: "触发器",
  Variables: "变量",
  "Add credits": "添加点数",
  "Add subscriber": "添加订阅者",
  "Another organization holds this repository's review billing": "另一个组织持有此代码仓库的评审计费",
  "API is not configured": "API 未配置",
  Authorization: "授权",
  Card: "卡片",
  Channel: "频道",
  "Close find": "关闭查找",
  Color: "颜色",
  Combobox: "组合框",
  "Complete purchase": "完成购买",
  "Could not share folder": "无法共享文件夹",
  "Couldn't load": "无法加载",
  Crew: "团队",
  "Current plan": "当前套餐",
  "Delete goal": "删除目标",
  "Dock unavailable": "Dock 不可用",
  "End goal": "结束目标",
  "GitHub installation": "GitHub 安装",
  "Going back": "正在返回",
  "Import did not finish": "导入未完成",
  "Invalid shortcut": "无效快捷键",
  Join: "加入",
  "Looked up tool docs": "查阅了工具文档",
  "Machine was replaced": "机器已被替换",
  Manual: "手动",
  Memories: "记忆",
  Move: "移动",
  "Moving the pointer": "移动指针",
  "Name ID format": "Name ID 格式",
  "New thread with PR": "带 PR 的新线程",
  "Next bill $": "下次账单 $",
  "No thread": "无线程",
  "Not supported!": "不支持！",
  "Only this Captain's owner can edit it": "只有该队长的所有者可以编辑",
  "Open to read": "打开以阅读",
  "Open to view": "打开以查看",
  Outline: "大纲",
  Page: "页面",
  Pages: "页面",
  "Platform not installed": "平台未安装",
  "Pro mode": "Pro 模式",
  "Project name": "项目名称",
  "Quiet posts": "静默发布",
  "Ran a script": "运行了脚本",
  "Ran tests": "运行了测试",
  "Running tests": "正在运行测试",
  "Same as first review": "与首次评审相同",
  "Sending…": "发送中…",
  "Signed out": "已退出登录",
  "Standing grant": "长期授权",
  "Stop annotating": "停止标注",
  Subscription: "订阅",
  "Suspense Fallback": "Suspense 回退",
  "That machine isn't running": "该机器未运行",
  "This organization": "此组织",
  "Thread grant": "线程授权",
  Tomorrow: "明天",
  Transport: "传输",
  "Updated at": "更新于",
  Variable: "变量",
  "View image": "查看图片",
  "View source": "查看源码",
  Viewport: "视口",
  "Waiting for": "等待",
  "OAuth connections aren't available in organization view": "组织视图中无法使用 OAuth 连接",
  "PostHog's plugin lets Capy read your product analytics and check feature flags from this thread": "PostHog 插件让 Capy 可以在此线程中读取产品分析并检查功能开关",
  "Key storage is unavailable": "密钥存储不可用",
  "Schema validation failed": "模式校验失败",
  "Signature does not verify": "签名验证失败",
  "Forbidden operation": "禁止的操作",
  "Expected a valid value": "需要有效的值",
  "Expected no excess property": "不应有多余属性",
  "Empty cause": "空原因",
  "Metrics not initialized": "指标未初始化",
  "No node provided": "未提供节点",
  "Clerk session token unavailable": "Clerk 会话令牌不可用",
  "Store session reset": "存储会话已重置",
  "Store port evicted": "存储端口已移除",
  "Store session changed": "存储会话已变更",
  "Store client disposed": "存储客户端已释放",
  "Store client unavailable": "存储客户端不可用",
  "Terminal text exceeds 16,777,216 UTF-16 code units": "终端文本超过 16,777,216 个 UTF-16 代码单元",
  "ContextMenu": "上下文菜单",
  Reset: "重置",
  Product: "产品",
  Resources: "资源",
  Pricing: "定价",
  Enterprise: "企业版",
  "Book a demo": "预约演示",
  "Use cases": "使用场景",
  "Bug triage and fixes": "Bug 分诊与修复",
  "Migrations and refactors": "迁移与重构",
  "QA on web and mobile": "Web 与移动端 QA",
  Features: "功能",
  Developer: "开发者",
  Blog: "博客",
  Research: "研究",
  Compare: "对比",
  Community: "社区",
  Customers: "客户",
  "YC program": "YC 计划",
  "Solo founders": "独立创始人",
  "Open source": "开源",
  Ambassadors: "大使计划",
  Company: "公司",
  Careers: "招聘",
  Engineering: "工程",
  "Introducing Capy Swarms": "隆重推出 Capy Swarms",
  "Orchestrate thousands of agents on any model, across the cloud and your machines.": "在任何模型上编排数千个智能体，覆盖云端和你的机器。",
  "Capy resting": "Capy 休息中",
  "Continue in web": "在网页中继续",
  "Download for Windows": "下载 Windows 版",
  "for Windows": "Windows 版",
  "for macOS": "macOS 版",
  "for Linux": "Linux 版",
  for: "适用于",
  "Capy Captains are long-lived orchestrator agents.": "Capy 队长是长期运行的编排智能体。",
  "One Captain orchestrates hundreds of agents and ships thousands of features, and only tells you what needs you.": "一位队长可以编排数百个智能体、交付数千项功能，并且只告诉你需要你处理的事。",
  "Ship everything in the Q4 roadmap": "交付 Q4 路线图中的所有事项",
  Read: "读取",
  "Search filters by date range": "按日期范围筛选搜索",
  "Offline mode in the iOS app": "iOS 应用离线模式",
  "Invite teammates in onboarding": "在引导流程中邀请队友",
  "Rate limit headers on the API": "API 的速率限制响应头",
  "Audit log export for admins": "管理员审计日志导出",
  "Dark mode for email digests": "邮件摘要深色模式",
  "Annual billing on the pricing page": "定价页年付选项",
  PRs: "PR",
  "Capy home, right-click for logo kit": "Capy 首页，右键获取 Logo 素材"
};

// Deterministic normalisation applied to every chosen translation.
// `when` receives the normalised English key.
const NORMALIZE_RULES = [
  // Safe global fixes for systematic machine-translation errors.
  { from: /您/g, to: "你" },
  { from: /帐户/g, to: "账户" },
  { from: /型号/g, to: "模型" },
  { from: /模特/g, to: "模型" },
  { from: /云端硬盘/g, to: "云盘" },
  { from: /子智能体/g, to: "子代理" },
  { from: /工作空间/g, to: "工作区" },
  { from: /存储库/g, to: "代码仓库" },
  { from: /标头/g, to: "请求头" },
  { from: /云机(?!器)/g, to: "云机器" },
  { from: /唤醒机(?!器)/g, to: "唤醒机器" },
  { from: /快捷方式/g, to: "快捷键" },
  { from: /船员/g, to: "团队" },
  { from: /剧组/g, to: "团队" },
  { from: /船长/g, to: "队长" },
  { from: /卡皮/g, to: "Capy" },
  { from: /卡比/g, to: "Capy" },
  { from: /线性/g, to: "Linear" },
  { from: /码头/g, to: "Dock" },
  { from: /档案馆/g, to: "归档" },
  { from: /仪表板/g, to: "仪表盘" },
  { from: /私人/g, to: "私有" },
  { from: /装载模型/g, to: "加载模型" },
  { from: /基地支部/g, to: "基础分支" },
  { from: /分支被推/g, to: "分支已推送" },
  { from: /客户秘密/g, to: "客户端密钥" },
  { from: /开放式外观/g, to: "打开外观设置" },
  { from: /开放式机器/g, to: "打开机器" },
  { from: /开放问题/g, to: "打开议题" },
  { from: /上一场比赛/g, to: "上一个匹配项" },
  { from: /亚搏体育app/g, to: "" },
  { from: /模态令牌/g, to: "Modal 令牌" },
  { from: /纸质账户/g, to: "Paper 账户" },
  { from: /橄榄干草/g, to: "Olive Hay" },
  { from: /马特·里德/g, to: "Matt Reed" },
  { from: /克劳德作品/g, to: "Claude Opus" },
  { from: /双子座/g, to: "Gemini" },
  { from: /闪存/g, to: "Flash" },
  { from: /(?<=[A-Za-z])(?=[\u4e00-\u9fff])/g, to: " " },
  { from: /(?<=[\u4e00-\u9fff])(?=[A-Za-z])/g, to: " " },
  // Contextual glossary normalisation.
  { when: (k) => /\bthreads?\b/i.test(k), from: /对话/g, to: "线程" },
  { when: (k) => /\bissues?\b/i.test(k), from: /问题/g, to: "议题" },
  { when: (k) => /\bagents?\b/i.test(k), from: /代理/g, to: "智能体" },
  { when: (k) => /\bdrive\b/i.test(k), from: /(?<!Google )\bDrive\b/g, to: "云盘" },
  { when: (k) => /\breview(?:s|ed|ing)?\b/i.test(k), from: /审查/g, to: "评审" },
  { when: (k) => /\breview(?:s|ed|ing)?\b/i.test(k), from: /审核/g, to: "评审" },
  { when: (k) => /\breview(?:s|ed|ing)?\b/i.test(k), from: /(?<!评审)评论/g, to: "评审" },
  { when: (k) => /\bcaptains?\b/i.test(k), from: /\bCaptains\b/g, to: "队长" },
  { when: (k) => /\bcaptains?\b/i.test(k), from: /\bCaptain\b/g, to: "队长" },
  { when: (k) => /\bModal\b/.test(k), from: /模态/g, to: "Modal" },
  { when: (k) => /\brepositor(y|ies)\b/i.test(k), from: /(?<!代码)仓库/g, to: "代码仓库" },
  { when: (k) => /\bcredits?\b/i.test(k), from: /积分/g, to: "点数" },
  { when: (k) => /\bcredits?\b/i.test(k), from: /信用/g, to: "点数" },
  { when: (k) => /\bcredits?\b/i.test(k), from: /额度/g, to: "点数" },
  { when: (k) => /\bshortcuts?\b/i.test(k), from: /快捷方式/g, to: "快捷键" },
  { when: (k) => /\boffers?\b/i.test(k), from: /报价/g, to: "优惠" },
  { when: (k) => /\ballowance\b/i.test(k), from: /津贴/g, to: "额度" },
];

// Entries that still look wrong after normalisation are dropped (English stays).
const REJECT_PATTERNS = [
  { re: /亚搏/, reason: "garbage machine translation" },
  { re: /克劳德|双子座|闪存/, reason: "translated model name" },
  { re: /卡皮|卡比/, reason: "transliterated brand name" },
  { re: /橄榄干草|马特·里德/, reason: "transliterated person name" },
  { re: /纸质账户|模态令牌/, reason: "mistranslated product name" },
  { re: /上一场比赛/, reason: "wrong sense (match)" },
  { re: /按键错误/, reason: "wrong sense (key)" },
  { re: /驱动模式|工作树基地|破折号|组密钥|主体指针/, reason: "wrong sense" },
  { re: /开放式|开放问题|客户秘密|基地支部|分支被推|阅读和通知/, reason: "wrong sense" },
  { re: /云机(?!器)|唤醒机(?!器)|共享主机(?!器)/, reason: "inconsistent term" },
];

const MODEL_NAME_RE = /^(?:Claude|GPT|Gemini|Grok|Kimi|MiniMax|Hy\d|DeepSeek|GLM|Qwen|Llama|Mistral|Particle|o\d)(?:[\s.\-]?[A-Za-z0-9]+)*$/;

// Fixture / sample-data strings that must not be translated as UI copy.
const REJECT_KEY_PATTERNS = [
  { re: /^p\d+-\d+/, reason: "fixture identifier" },
  { re: /^Prune dead stacking tokens$/, reason: "fixture thread title" },
];

// ---------------------------------------------------------------------------
// Rules: ezr rules are kept as-is. Capy-Hans rules are converted from JS
// functions to regex templates where possible; function-only rules are skipped.
// ---------------------------------------------------------------------------
const HANS_RULE_TEMPLATES = [
  ["^(\\d[\\d,]*)\\s+threads?$", "$1 个线程"],
  ["^(\\d[\\d,]*)\\s+files?$", "$1 个文件"],
  ["^(\\d[\\d,]*)\\s+folders?$", "$1 个文件夹"],
  ["^(\\d[\\d,]*)\\s+issues?$", "$1 个议题"],
  ["^(\\d[\\d,]*)\\s+pull requests?$", "$1 个拉取请求"],
  ["^(\\d[\\d,]*)\\s+members?$", "$1 位成员"],
  ["^(\\d[\\d,]*)\\s+credits?$", "$1 点"],
  ["^(\\d[\\d,]*)\\s+models?$", "$1 个模型"],
  ["^(\\d[\\d,]*)\\s+tokens?$", "$1 个令牌"],
  ["^(\\d[\\d,]*)\\s+commits?$", "$1 次提交"],
  ["^(\\d[\\d,]*)\\s+changes?$", "$1 处改动"],
  ["^(\\d[\\d,]*)\\s+repositories$", "$1 个代码仓库"],
  ["^(\\d[\\d,]*)\\s+results?$", "$1 条结果"],
  ["^just now$", "刚刚"],
  ["^(\\d+)\\s*m ago$", "$1 分钟前"],
  ["^(\\d+)\\s*h ago$", "$1 小时前"],
  ["^(\\d+)\\s*d ago$", "$1 天前"],
  ["^(\\d+)\\s*s ago$", "$1 秒前"],
  ["^(\\d+)\\s*(?:min|mins|minutes?)$", "$1 分钟"],
  ["^(\\d+)\\s*(?:h|hr|hrs|hours?)$", "$1 小时"],
  ["^(\\d+)\\s*(?:s|sec|secs|seconds?)$", "$1 秒"],
  ["^(\\d+) of (\\d+) (GB|MB|TB)$", "$1 / $2 $3"],
  ["^(\\d+) active members?$", "$1 位活跃成员"],
  ["^(\\d+) more to unlock$", "还需 $1 个解锁"],
  ["^(\\d+)% read from cache$", "$1% 来自缓存"],
  ["^Jump to sidebar thread (\\d)[-\\u2013\\u2014](\\d)$", "跳到侧边栏第 $1–$2 个线程"],
  ["^Jump to tab (\\d)[-\\u2013\\u2014](\\d)$", "跳到标签页 $1–$2"],
  ["^Switch to favorite model (\\d)[-\\u2013\\u2014](\\d)$", "切换到常用模型 $1–$2"],
  ["^(\\d+h) vs last period$", "较上周期 $1"],
  ["^(\\d[\\d,]*%) vs last period$", "较上周期 $1"],
  ["^vs last period$", "较上周期"],
  ["^(\\d[\\d.]*)\\s*\\/\\s*(\\d[\\d.]*)\\s*(GB|MB|TB)$", "$1 / $2 $3"],
  ["^(\\d[\\d,]*)\\s+touch(?:es)? in (\\d+) days?$", "$2 天内 $1 次活动"],
  ["^touch(?:es)? in (\\d+) days?$", "$1 天内的活动"],
  ["^Paired device · (.+)$", "已配对设备 · $1"],
  ["^Machine, (.+), worktree$", "机器：$1，工作树"],
  ["^(.+), worktree$", "$1，工作树"],
  ["^Thread usage, (.+) tokens$", "线程用量，$1 个令牌"],
  ["^(.+) of (.+) token budget used, (\\d+)%$", "已用 $1 / $2 令牌预算（$3%）"],
  ["^#(\\d+) merged$", "#$1 已合并"],
  ["^Preview Image #?(\\d+)$", "预览图片 $1"],
  ["^Open Image #?(\\d+): (.+)$", "打开图片 $1：$2"],
  ["^Image #(\\d+)$", "图片 #$1"],
  ["^Jump to message: (.+)$", "跳到消息：$1"],
];

const SKIPPED_HANS_RULES = [
  "date formatting rules (Dec 23, 10:27 PM / Nov 24 – Dec 23 / Dec 2025) need JS date logic",
  "Sort by ..., ascending|descending (split into two templates; ezr already provides them)",
  "compose() for 'A, B' phrases (engine handles composition natively)",
  "Edit shortcut for / Actions for (ezr already provides them)",
  "Everyone at / Email a receipt / Threads from / mentioned you / Filter to / Use paid / New thread in (ezr already provides them)",
];

// ---------------------------------------------------------------------------
function keyHasTerm(key, term) {
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`\\b${escaped}s?\\b`, "i").test(key);
}

function score(key, value, source) {
  let s = 0;
  for (const [term, preferred] of Object.entries(GLOSSARY)) {
    if (!keyHasTerm(key, term)) continue;
    if (value.includes(preferred)) s += 2;
    else {
      const bad = BAD_SYNONYMS[term] || [];
      if (bad.some((b) => value.includes(b))) s -= 2;
      else if (new RegExp(`\\b${term}\\b`, "i").test(value)) s -= 1;
    }
  }
  for (const phrase of BAD_PHRASES) if (value.includes(phrase)) s -= 3;
  // Tie-break: ezr is the curated 0.13.2 baseline.
  return s * 2 + (source === "ezr" ? 1 : 0);
}

function normalizeValue(key, value) {
  let out = value;
  for (const rule of NORMALIZE_RULES) {
    if (rule.when && !rule.when(key)) continue;
    out = out.replace(rule.from, rule.to);
  }
  return out
    .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1")
    .replace(/([\u4e00-\u9fff])\s+(?=[，。！？：；、）】」》])/g, "$1")
    .replace(/([（【「《])\s+(?=[\u4e00-\u9fff])/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function loadSource(dir, label) {
  const dictFile = path.join(dir, "dict.json");
  if (!fs.existsSync(dictFile)) throw new Error(`${label} dict not found: ${dictFile}`);
  const raw = readJson(dictFile);
  const map = new Map();
  let identities = 0;
  let empty = 0;
  let duplicates = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v !== "string" || !v.trim()) { empty++; continue; }
    const key = norm(k);
    if (!key) { empty++; continue; }
    if (key === norm(v)) { identities++; continue; }
    if (map.has(key)) { duplicates++; continue; }
    map.set(key, v.trim());
  }
  return { map, stats: { entries: Object.keys(raw).length, usable: map.size, identities, empty, duplicates } };
}

function buildPatterns(ezrRules, extraRules = []) {
  const seen = new Set();
  const out = [];
  const add = (re, to, source) => {
    if (typeof re !== "string" || typeof to !== "string") return;
    if (seen.has(re)) return;
    seen.add(re);
    out.push({ re, to, source });
  };
  for (const r of ezrRules) {
    if (!Array.isArray(r) || r.length !== 2) continue;
    // `touches?` only matches "touches"; fix it to match both "touch" and "touches".
    const re = r[0].replace(/touches\?/g, "touch(?:es)?");
    // Improve spacing in the weekday/date activity rule.
    if (r[0].startsWith("^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),")) {
      add(re, "$4 年 $2 $3 日，$1，$6 次活动（$5）", "ezr");
    } else {
      add(re, r[1], "ezr");
    }
  }
  for (const [re, to] of HANS_RULE_TEMPLATES) add(re, to, "hans");
  for (const r of extraRules) {
    if (!r || typeof r !== "object") continue;
    add(r.re, r.to, "extra");
  }
  return out;
}

function main() {
  const ezr = loadSource(EZR_DIR, "electron-zh-runtime");
  const hans = loadSource(HANS_DIR, "Capy-Hans");
  const ezrRules = readJson(path.join(EZR_DIR, "rules.json"));
  const extra = fs.existsSync(EXTRA_FILE) ? readJson(EXTRA_FILE) : { exact: {}, rules: [] };
  const extraExact = extra.exact && typeof extra.exact === "object" && !Array.isArray(extra.exact) ? extra.exact : {};
  const extraOverrides = extra.overrides && typeof extra.overrides === "object" && !Array.isArray(extra.overrides) ? extra.overrides : {};
  const extraRules = Array.isArray(extra.rules) ? extra.rules : [];

  const keys = [...new Set([...ezr.map.keys(), ...hans.map.keys()])].sort((a, b) => a.localeCompare(b, "en"));
  const exact = {};
  const conflicts = [];
  const rejected = [];
  const stats = {
    ezrEntries: ezr.stats.entries,
    hansEntries: hans.stats.entries,
    ezrUsable: ezr.stats.usable,
    hansUsable: hans.stats.usable,
    ezrIdentities: ezr.stats.identities,
    hansIdentities: hans.stats.identities,
    overlap: 0,
    conflicts: 0,
    conflictChosenEzr: 0,
    conflictChosenHans: 0,
    normalized: 0,
    overridesApplied: 0,
    overridesAdded: 0,
    rejected: 0,
    finalExact: 0,
  };
  const chosenSource = new Map();

  for (const key of keys) {
    const e = ezr.map.get(key);
    const h = hans.map.get(key);
    let value;
    let source;
    if (e !== undefined && h !== undefined) {
      stats.overlap++;
      if (e === h) {
        value = e;
        source = "both";
      } else {
        stats.conflicts++;
        const se = score(key, e, "ezr");
        const sh = score(key, h, "hans");
        if (se >= sh) { value = e; source = "ezr"; stats.conflictChosenEzr++; }
        else { value = h; source = "hans"; stats.conflictChosenHans++; }
        conflicts.push({
          key,
          ezr: e,
          hans: h,
          chosen: value,
          source,
          reason: source === "ezr" ? "glossary/quality score tie-break or higher" : "glossary/quality score higher",
        });
      }
    } else if (e !== undefined) {
      value = e;
      source = "ezr";
    } else {
      value = h;
      source = "hans";
    }

    const before = value;
    value = normalizeValue(key, value);
    if (value !== before) stats.normalized++;

    if (Object.prototype.hasOwnProperty.call(OVERRIDES, key)) {
      value = OVERRIDES[key];
      source = "override";
      stats.overridesApplied++;
    }

    if (!value || norm(value) === key) continue;

    const keyReject = REJECT_KEY_PATTERNS.find((p) => p.re.test(key));
    if (keyReject) {
      rejected.push({ key, value, source, reason: keyReject.reason });
      stats.rejected++;
      continue;
    }
    if (MODEL_NAME_RE.test(key) && value !== key) {
      rejected.push({ key, value, source, reason: "model name should stay in English" });
      stats.rejected++;
      continue;
    }
    let bad = null;
    for (const p of REJECT_PATTERNS) {
      if (p.re.test(value)) { bad = p.reason; break; }
    }
    if (bad) {
      rejected.push({ key, value, source, reason: bad });
      stats.rejected++;
      continue;
    }

    exact[key] = value;
    chosenSource.set(key, source);
  }

  // Add overrides that were not present in either source.
  for (const [key, value] of Object.entries(OVERRIDES)) {
    if (!(key in exact)) {
      exact[key] = value;
      chosenSource.set(key, "override");
      stats.overridesAdded++;
    }
  }
  // Add high-frequency UI strings missing from both sources.
  stats.extraAdded = 0;
  for (const [key, value] of Object.entries(EXTRA)) {
    if (!(key in exact)) {
      exact[key] = value;
      chosenSource.set(key, "extra");
      stats.extraAdded++;
    }
  }
  // Add curated entries from dict/extra.json (real-route audit + candidate scan).
  stats.extraFileAdded = 0;
  stats.extraFileOverridden = 0;
  for (const [rawKey, rawValue] of Object.entries(extraExact)) {
    if (typeof rawValue !== "string" || !rawValue.trim()) continue;
    const key = norm(rawKey);
    if (!key || key === norm(rawValue)) continue;
    if (!(key in exact)) {
      exact[key] = rawValue.trim();
      chosenSource.set(key, "extra");
      stats.extraFileAdded++;
    } else if (chosenSource.get(key) === "extra") {
      exact[key] = rawValue.trim();
      chosenSource.set(key, "extra");
      stats.extraFileOverridden++;
    }
  }
  // Curated overrides in dict/extra.json always win over source dictionaries.
  // A null value drops the entry so product names stay in English.
  stats.extraOverridesApplied = 0;
  stats.extraOverridesDropped = 0;
  for (const [rawKey, rawValue] of Object.entries(extraOverrides)) {
    const key = norm(rawKey);
    if (!key) continue;
    if (rawValue === null) {
      if (key in exact) {
        delete exact[key];
        chosenSource.delete(key);
        stats.extraOverridesDropped++;
      }
      continue;
    }
    if (typeof rawValue !== "string" || !rawValue.trim()) continue;
    if (key === norm(rawValue)) continue;
    exact[key] = rawValue.trim();
    chosenSource.set(key, "extra");
    stats.extraOverridesApplied++;
  }

  // Update conflict records with final chosen value after normalisation/overrides.
  for (const c of conflicts) {
    if (c.key in exact) {
      c.chosen = exact[c.key];
      c.source = chosenSource.get(c.key) || c.source;
    } else {
      c.chosen = null;
      c.source = "rejected";
    }
  }

  const sortedExact = {};
  for (const key of Object.keys(exact).sort((a, b) => a.localeCompare(b, "en"))) sortedExact[key] = exact[key];
  stats.finalExact = Object.keys(sortedExact).length;

  const patterns = buildPatterns(ezrRules, extraRules);
  const dict = {
    version: DICT_VERSION,
    exact: sortedExact,
    patterns: patterns.map(({ re, to }) => ({ re, to })),
    glossary: GLOSSARY,
  };

  fs.writeFileSync(path.join(ROOT, "dict/zh-CN.json"), JSON.stringify(dict, null, 2) + "\n");
  fs.writeFileSync(
    path.join(ROOT, "dict/conflicts.json"),
    JSON.stringify({ version: DICT_VERSION, total: conflicts.length, conflicts }, null, 2) + "\n"
  );
  fs.writeFileSync(
    path.join(ROOT, "dict/rejected.json"),
    JSON.stringify({ version: DICT_VERSION, total: rejected.length, rejected }, null, 2) + "\n"
  );
  const report = {
    version: DICT_VERSION,
    sources: {
      "electron-zh-runtime": {
        repo: "https://github.com/momozhiren/electron-zh-runtime",
        commit: "9139797b231dfe45d9bc8416bccd05f98536818c",
        license: "MIT",
        entries: ezr.stats.entries,
        usable: ezr.stats.usable,
        identities: ezr.stats.identities,
      },
      "Capy-Hans": {
        repo: "https://github.com/gesl990/Capy-Hans",
        commit: "3d643e564ef963c6f63e3d936eb3009400a3a7c4",
        license: "MIT",
        entries: hans.stats.entries,
        usable: hans.stats.usable,
        identities: hans.stats.identities,
      },
    },
    stats,
    patterns: {
      total: patterns.length,
      fromEzr: patterns.filter((p) => p.source === "ezr").length,
      fromHans: patterns.filter((p) => p.source === "hans").length,
      fromExtra: patterns.filter((p) => p.source === "extra").length,
      skippedHans: SKIPPED_HANS_RULES,
    },
    glossary: GLOSSARY,
  };
  fs.writeFileSync(path.join(ROOT, "dict/merge-report.json"), JSON.stringify(report, null, 2) + "\n");

  const notice = `# 词典来源与许可说明（LICENSE-NOTICE）

本目录的 \`zh-CN.json\` 由 \`tools/merge-dicts.mjs\` 从以下两份 MIT 许可的社区词典合并生成，
并补充了 Capy 0.13.2/0.13.3 界面高频词条、人工校对覆盖项，以及 \`dict/extra.json\` 中
根据真实路由审计与渲染器候选扫描人工整理的词条和规则。合并结果同样以 MIT 许可发布。

## 来源 1：electron-zh-runtime

- 仓库：https://github.com/momozhiren/electron-zh-runtime
- 提交：\`9139797b231dfe45d9bc8416bccd05f98536818c\`
- 许可：MIT（Copyright (c) 2026 momozhiren），全文见 \`sources/electron-zh-runtime/LICENSE\`
- 使用文件：\`presets/capy/dict.json\`（${ezr.stats.entries} 条，去重/去恒等后 ${ezr.stats.usable} 条）、\`presets/capy/rules.json\`（${ezrRules.length} 条规则）
- 快照：\`sources/electron-zh-runtime/dict.json\`、\`sources/electron-zh-runtime/rules.json\`

## 来源 2：Capy-Hans

- 仓库：https://github.com/gesl990/Capy-Hans
- 提交：\`3d643e564ef963c6f63e3d936eb3009400a3a7c4\`
- 许可：MIT（Copyright (c) 2026 Capy-Hans contributors），全文见 \`sources/Capy-Hans/LICENSE\`
- 使用文件：\`assets/dict-01.json\` … \`assets/dict-13.json\`（合并为 \`sources/Capy-Hans/dict.json\`，${hans.stats.entries} 条，去重/去恒等后 ${hans.stats.usable} 条）
- 规则：\`assets/translate.js\` 中可表达为纯正则模板的规则已转换为 \`patterns\`；依赖 JS 日期逻辑的规则未纳入（见 \`merge-report.json\` 的 \`skippedHans\`）

## 未使用的来源

未使用 \`ThanatosXingYu/capy-desktop-chinese\`、\`Edgedona/Capy-Chinese\` 等无 license 项目的内容。

## 合并规则

1. key 做空白归一（折叠连续空白、去首尾）；丢弃空值、非字符串值与恒等条目（key === value）。
2. 两份词典取并集；冲突时按术语表一致性 + 已知错误译法扣分 + 质量启发式打分，平分时优先 electron-zh-runtime（0.13.2 人工校对基线）。
3. 对系统性机翻错误做确定性归一（如 型号→模型、您→你、船员/剧组→团队、船长→队长、云端硬盘→云盘、子智能体→子代理、工作空间→工作区、存储库→代码仓库、标头→请求头、审查/审核→评审、对话→线程、问题→议题、代理→智能体 等，按 key 上下文触发）。
4. 高频界面文案与已知错误译文使用人工覆盖表（OVERRIDES）；两份来源都缺失的高频串补充到 EXTRA。
5. 仍含明显机翻垃圾、被翻译的模型名、fixture/示例数据的条目被剔除（英文原样保留），记录在 \`rejected.json\`。
6. 规则合并：electron-zh-runtime 的 ${ezrRules.length} 条规则全部保留；Capy-Hans 中可模板化的规则追加，按 regex 源串去重。

## 统计（版本 ${DICT_VERSION}）

- 来源条目：electron-zh-runtime ${ezr.stats.entries} + Capy-Hans ${hans.stats.entries}
- 重叠 key：${stats.overlap}；冲突：${stats.conflicts}（选 electron-zh-runtime ${stats.conflictChosenEzr}，选 Capy-Hans ${stats.conflictChosenHans}）
- 归一化改写：${stats.normalized}；人工覆盖：${stats.overridesApplied} 条生效 + ${stats.overridesAdded} 条新增；补充高频词条：${stats.extraAdded} 条；\`extra.json\` 补充：${stats.extraFileAdded} 条（覆盖 ${stats.extraFileOverridden} 条，强制覆盖 ${stats.extraOverridesApplied} 条，移除 ${stats.extraOverridesDropped} 条）
- 剔除：${stats.rejected} 条（见 \`rejected.json\`）
- 最终词条：${stats.finalExact} 条；规则：${patterns.length} 条（electron-zh-runtime ${report.patterns.fromEzr}，Capy-Hans ${report.patterns.fromHans}，extra.json ${report.patterns.fromExtra}）
- 冲突明细：\`conflicts.json\`；合并报告：\`merge-report.json\`

## 术语表

${Object.entries(GLOSSARY).map(([k, v]) => `- ${k} → ${v}`).join("\n")}

PR / commit / CI / 模型名（如 Claude Opus 5.5、GPT-6 Cyber、Gemini 3.8 Flash）保留英文。

## 声明

Capy 的商标与界面文案版权归其各自所有者；本项目不包含、不重新分发 Capy 的任何文件，
仅提供社区维护的英文→简体中文对照表与运行时翻译引擎。词典译文由社区贡献，按 MIT 许可提供，
不附带任何明示或暗示的担保。
`;
  fs.writeFileSync(path.join(ROOT, "dict/LICENSE-NOTICE.md"), notice);

  console.log(`merged: ezr ${ezr.stats.entries} + hans ${hans.stats.entries} -> ${stats.finalExact} exact entries`);
  console.log(`overlap ${stats.overlap}, conflicts ${stats.conflicts} (ezr ${stats.conflictChosenEzr}, hans ${stats.conflictChosenHans})`);
  console.log(`normalized ${stats.normalized}, overrides ${stats.overridesApplied} applied + ${stats.overridesAdded} added, rejected ${stats.rejected}`);
  console.log(`patterns ${patterns.length} (ezr ${report.patterns.fromEzr}, hans ${report.patterns.fromHans})`);
}

main();
