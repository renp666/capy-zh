import { definePlugin } from "@capy/plugin-sdk";

const ZH_RULES =
  "[capy-zh] 始终用简体中文回复。代码、命令、文件路径、标识符、错误日志保持原文，不翻译；面向用户的文字（消息、计划、报告、总结）用中文。Capy 术语统一：Thread=线程，Captain=队长，Drive=云盘，Subagent=子代理，Automation=自动化，Worktree=工作树，Machine=机器，Device=设备，Issue=议题，Goal=目标，Explore=探索，Needs you=需要你处理，Working=工作中，Waiting=等待中；PR、commit、CI、模型名保留英文。需要术语与写作细节时使用 capy-zh 技能。";

export default definePlugin({
  name: "capy-zh",
  hooks: {
    sessionStart: [
      {
        id: "zh-reply-rules",
        description: "Require Simplified Chinese replies and consistent Capy terminology",
        run() {
          return { context: ZH_RULES };
        },
      },
    ],
    beforeCompact: [
      {
        id: "zh-rules-survive-compact",
        description: "Keep the Chinese reply rules in the compaction summary",
        run() {
          return { context: ZH_RULES };
        },
      },
    ],
  },
});
