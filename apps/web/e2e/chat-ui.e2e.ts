import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";
import { CODEX_SIDE_CHAT_CAPABILITY, type AgentMaintenanceJob, type ConversationCompaction, type SideChatView } from "@controller-center/protocol";

const webVersion = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version as string;
const now = "2026-09-10T00:00:00.000Z";
const node = {
  id: "qa-node",
  machineId: "qa-node",
  name: "移动工作站",
  reportedName: "qa-node",
  platform: "linux",
  arch: "x64",
  agentVersion: "0.1.0",
  runtime: "codex",
  codexVersion: "codex-cli 0.153.0",
  permissionMode: "danger-full-access",
  maxConcurrentRuns: 3,
  activeRuns: 1,
  status: "online",
  lastSeenAt: now,
  workspaces: [{
    id: "qa-workspace",
    nodeId: "qa-node",
    name: "Controller Center",
    path: "/workspace/controller-center",
    source: "default",
    isDefault: true,
    status: "valid",
    validationError: null,
    lastValidatedAt: now,
    archivedAt: null,
    conversationCount: 1,
    createdAt: now,
    updatedAt: now,
  }],
  models: [{
    id: "gpt-6-astra",
    displayName: "GPT-6-Astra",
    isDefault: true,
    defaultReasoningEffort: "medium",
    supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({ reasoningEffort })),
  }],
};

const conversation = {
  id: "qa-conversation",
  nodeId: "qa-node",
  workspaceId: "qa-workspace",
  title: "检查长内容、代码与公式",
  model: "gpt-6-astra",
  effort: "high",
  clientRequestId: "qa-request",
  remoteThreadId: "qa-thread",
  status: "ready",
  error: null,
  pinnedAt: null,
  latestRunStatus: "running",
  tokenUsage: {
    totalTokens: 456_789,
    contextTokens: 123_456,
    modelContextWindow: 400_000,
    updatedAt: now,
  },
  createdAt: now,
  updatedAt: now,
};

const run = {
  id: "qa-run",
  conversationId: conversation.id,
  prompt: "请给出包含代码块、表格和公式的完整说明。",
  model: "gpt-6-astra",
  effort: "high",
  clientRequestId: "qa-run-request",
  remoteTurnId: "qa-turn",
  status: "running",
  progressPhase: "working",
  progressLabel: "正在处理文件",
  progressUpdatedAt: now,
  recoveryDeadlineAt: null,
  error: null,
  createdAt: now,
  startedAt: now,
  finishedAt: null,
};

const markdown = String.raw`# 渲染检查

这是一个包含 **粗体**、列表、表格、行内公式 $E = mc^2$、Codex 常用的公式 \(a^2+b^2=c^2\) 和链接的流式回答。

## 代码块

~~~typescript
export async function scheduleTask(clientId: string, prompt: string) {
  const response = await fetch(\`/api/clients/\${clientId}/tasks\`, { method: "POST", body: JSON.stringify({ prompt, stream: true, veryLongConfigurationName: "abcdefghijklmnopqrstuvwxyz-0123456789" }) });
  return response.json();
}
~~~

## 公式

$$
\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}
$$

\[
\boxed{\sum_{k=1}^{n} k = \frac{n(n+1)}{2}}
\]

## 状态表

| 状态 | 含义 | 用户操作 |
| --- | --- | --- |
| running | 正在持续接收增量内容 | 可以中止 |
| waiting | 等待用户确认 | 处理审批 |
| completed | 本轮执行完成 | 继续对话 |

> 长内容必须只让消息区域滚动，不能把输入框或整个页面顶出可视区域。

1. 第一项检查滚动。
2. 第二项检查代码横向滚动。
3. 第三项检查移动端宽度。

[打开本地报告](/home/ubuntu/documents/report.md) · [打开脚本](/home/ubuntu/documents/task.py) · [访问外部文档](https://example.com/docs)

![生成的封面](/home/ubuntu/documents/preview.png)

定位引用：/home/ubuntu/documents/task.py:2, 以及 ${"`"}/home/ubuntu/documents/task.py:3,${"`"}。

${"补充说明：流式内容到达时保持在底部；用户主动向上阅读后停止自动跟随。\n\n".repeat(14)}`;

const longConversationHistory = Array.from({ length: 160 }, (_, index) => {
  const occurredAt = new Date(Date.parse(now) - (160 - index) * 1_000).toISOString();
  return {
    id: `history-message-${index}`,
    conversationId: conversation.id,
    runId: null,
    role: index % 2 === 0 ? "user" : "assistant",
    content: index % 2 === 0
      ? `历史任务 ${index + 1}：检查第 ${index + 1} 个模块。`
      : `历史回复 ${index + 1}\n\n已完成这一阶段的检查，并保留了简要结果。`,
    revision: 1,
    complete: true,
    attachmentIds: [],
    createdAt: occurredAt,
    updatedAt: occurredAt,
  };
});

async function mockControlCenter(page: Page, options: {
  idleConversation?: boolean;
  paginatedHistory?: boolean;
  unopenedNode?: boolean;
  historyCollapsed?: boolean;
  fastSupported?: boolean;
  outputStats?: { estimatedTokens: number; elapsedMs: number; averageTokensPerSecond: number | null; recentTokensPerSecond: number | null };
} = {}) {
  const presenceReports: Array<{ conversationId?: string | null; visible?: boolean }> = [];
  const quickSearchRequests: string[] = [];
  const compactRequests: Array<{ clientRequestId?: string }> = [];
  const compactionDismissRequests: Array<{ compactionId?: string }> = [];
  const workspaceFileRequests: Array<{ path?: string; baseFileId?: string; recordHistory?: boolean }> = [];
  let workspaceFileHistory: Array<{
    id: string;
    conversationId: string;
    path: string;
    name: string;
    mediaType: string;
    size: number;
    openCount: number;
    firstOpenedAt: string;
    lastOpenedAt: string;
  }> = [];
  let workspaceFileHistoryClock = 0;
  let compactionState: ConversationCompaction | null = null;
  const conversationResponse = () => ({
    ...conversation,
    latestRunStatus: options.idleConversation ? "completed" : conversation.latestRunStatus,
    compaction: compactionState,
  });
  const runResponse = options.idleConversation
    ? { ...run, status: "completed", remoteTurnId: null, progressPhase: null, progressLabel: null, finishedAt: now }
    : run;
  await page.addInitScript(({ unopenedNode, historyCollapsed }) => {
    sessionStorage.setItem("controller-center:selected-node", "qa-node");
    if (!unopenedNode) sessionStorage.setItem("controller-center:selected-conversation", "qa-conversation");
    if (historyCollapsed) localStorage.setItem("controller-center:history-collapsed", "true");
  }, { unopenedNode: Boolean(options.unopenedNode), historyCollapsed: Boolean(options.historyCollapsed) });
  await page.context().route("https://images.example.test/**", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "image/png",
      body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
    });
  });
  await page.context().route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [options.fastSupported ? { ...node, capabilities: ["fast_mode_v1"], models: [
        { ...node.models[0], supportsFastMode: true },
        { ...node.models[0], id: "standard-only", displayName: "Standard only", isDefault: false, supportsFastMode: false },
      ] } : node] } });
    } else if (url.pathname === `/api/nodes/${node.id}/workspaces`) {
      await route.fulfill({ json: { data: node.workspaces } });
    } else if (url.pathname === "/api/conversations") {
      if (!url.searchParams.has("nodeId")) quickSearchRequests.push(url.search);
      await route.fulfill({ json: { data: [conversationResponse()] } });
    } else if (url.pathname === `/api/conversations/${conversation.id}/workspace-file-history` && route.request().method() === "GET") {
      await route.fulfill({ json: { data: workspaceFileHistory } });
    } else if (url.pathname.startsWith(`/api/conversations/${conversation.id}/workspace-file-history/`) && route.request().method() === "DELETE") {
      const fileId = decodeURIComponent(url.pathname.slice(url.pathname.lastIndexOf("/") + 1));
      workspaceFileHistory = workspaceFileHistory.filter((file) => file.id !== fileId);
      await route.fulfill({ status: 204 });
    } else if (url.pathname === `/api/conversations/${conversation.id}/workspace-files`) {
      const request = route.request().postDataJSON() as { path?: string; baseFileId?: string; recordHistory?: boolean };
      workspaceFileRequests.push(request);
      if (request.path === "missing.md") {
        await route.fulfill({ status: 404, json: { error: "文件不存在", code: "not_found" } });
        return;
      }
      if (request.path === "huge.bin") {
        await route.fulfill({ status: 413, json: { error: "文件超过 8388608 字节的预览限制", code: "too_large",
          details: { nodeId: node.id, path: "/home/ubuntu/documents/实际目录/large #?.bin" },
        } });
        return;
      }
      const tsv = request.path === "data.tsv";
      const script = request.path === "/home/ubuntu/documents/task.py";
      const image = request.path === "preview.png" || request.path === "/home/ubuntu/documents/preview.png";
      const html = request.path === "/home/ubuntu/documents/interactive.html";
      const stylesheet = request.path === "theme.css";
      const htmlScript = request.path === "page.js";
      const details = request.path === "details.md";
      const fileInfo = html
        ? { id: "workspace-file-html", historyId: "history-html", path: "/home/ubuntu/documents/interactive.html", name: "interactive.html", mediaType: "text/html; charset=utf-8" }
        : stylesheet
          ? { id: "workspace-file-css", historyId: "history-css", path: "/home/ubuntu/documents/theme.css", name: "theme.css", mediaType: "text/css; charset=utf-8" }
          : htmlScript
            ? { id: "workspace-file-html-script", historyId: "history-html-script", path: "/home/ubuntu/documents/page.js", name: "page.js", mediaType: "text/javascript; charset=utf-8" }
            : details
              ? { id: "workspace-file-details", historyId: "history-details", path: "/home/ubuntu/documents/details.md", name: "details.md", mediaType: "text/markdown; charset=utf-8" }
      : tsv
        ? { id: "workspace-file-tsv", historyId: "history-tsv", path: "/home/ubuntu/documents/data.tsv", name: "data.tsv", mediaType: "text/tab-separated-values; charset=utf-8" }
        : script
          ? { id: "workspace-file-script", historyId: "history-script", path: "/home/ubuntu/documents/task.py", name: "task.py", mediaType: "text/x-python; charset=utf-8" }
          : image
            ? { id: "workspace-file-image", historyId: "history-image", path: "/home/ubuntu/documents/preview.png", name: "preview.png", mediaType: "image/png" }
          : { id: "workspace-file-markdown", historyId: "history-markdown", path: "/home/ubuntu/documents/report.md", name: "report.md", mediaType: "text/markdown; charset=utf-8" };
      let history;
      if (request.recordHistory !== false) {
        workspaceFileHistoryClock += 1;
        const existingHistory = workspaceFileHistory.find((file) => file.path === fileInfo.path);
        const openedAt = new Date(Date.parse(now) + workspaceFileHistoryClock * 1_000).toISOString();
        history = {
          id: existingHistory?.id ?? fileInfo.historyId,
          conversationId: conversation.id,
          path: fileInfo.path,
          name: fileInfo.name,
          mediaType: fileInfo.mediaType,
          size: 64,
          openCount: (existingHistory?.openCount ?? 0) + 1,
          firstOpenedAt: existingHistory?.firstOpenedAt ?? openedAt,
          lastOpenedAt: openedAt,
        };
        workspaceFileHistory = [history, ...workspaceFileHistory.filter((file) => file.path !== fileInfo.path)];
        await page.evaluate((conversationId) => {
          window.dispatchEvent(new CustomEvent("controller-center:workspace-file-history", { detail: { conversationId } }));
        }, conversation.id);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
      await route.fulfill({ status: 201, json: { file: {
        id: fileInfo.id,
        conversationId: conversation.id,
        name: fileInfo.name,
        path: fileInfo.path,
        mediaType: fileInfo.mediaType,
        size: 64,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: `/api/workspace-files/${fileInfo.id}/content`,
      }, ...(history ? { history } : {}) } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-markdown") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-markdown",
        conversationId: conversation.id,
        name: "report.md",
        path: "/home/ubuntu/documents/report.md",
        mediaType: "text/markdown; charset=utf-8",
        size: 64,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-markdown/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-tsv") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-tsv",
        conversationId: conversation.id,
        name: "data.tsv",
        path: "/home/ubuntu/documents/data.tsv",
        mediaType: "text/tab-separated-values; charset=utf-8",
        size: 64,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-tsv/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-script") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-script",
        conversationId: conversation.id,
        name: "task.py",
        path: "/home/ubuntu/documents/task.py",
        mediaType: "text/x-python; charset=utf-8",
        size: 64,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-script/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-image") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-image",
        conversationId: conversation.id,
        name: "preview.png",
        path: "/home/ubuntu/documents/preview.png",
        mediaType: "image/png",
        size: 68,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-image/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-svg") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-svg",
        conversationId: conversation.id,
        name: "unsafe.svg",
        path: "/home/ubuntu/documents/unsafe.svg",
        mediaType: "image/svg+xml",
        size: 256,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-svg/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-html") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-html",
        conversationId: conversation.id,
        name: "interactive.html",
        path: "/home/ubuntu/documents/interactive.html",
        mediaType: "text/html; charset=utf-8",
        size: 256,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-html/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-details") {
      await route.fulfill({ status: 200, json: { file: {
        id: "workspace-file-details",
        conversationId: conversation.id,
        name: "details.md",
        path: "/home/ubuntu/documents/details.md",
        mediaType: "text/markdown; charset=utf-8",
        size: 64,
        expiresAt: "2026-09-10T00:05:00.000Z",
        contentUrl: "/api/workspace-files/workspace-file-details/content",
      } } });
    } else if (url.pathname === "/api/workspace-files/workspace-file-markdown/content") {
      await route.fulfill({ status: 200, contentType: "text/markdown; charset=utf-8", body: "# Agent 报告\n\n这是一份由当前 Agent 生成的示例文档，用于确认文件预览页面的阅读体验。\n\n[跳到本次处理](#本次处理)\n\n## 本次处理\n\n- 文件内容已从 Agent 工作目录安全读取\n- Markdown 保持原有结构和链接能力\n- 较窄内容在页面中居中展示\n\n- [x] 已完成的待办事项\n- [ ] 尚未完成的待办事项\n\n<details open><summary>安全原生 HTML</summary>白名单内容可见</details><script data-unsafe-script>document.body.dataset.unsafe='true'</script>\n\n![Agent 生成的预览图](preview.png)\n\n![外部图片](https://images.example.test/external.png)\n\n```mermaid\ngraph LR\n  Agent --> Preview\n```\n\n> 文件为只读临时预览，重新打开时会读取最新内容。\n\n[打开相对表格](data.tsv)\n\n[打开不存在文件](missing.md)\n\n[打开过大文件](huge.bin)" });
    } else if (url.pathname === "/api/workspace-files/workspace-file-tsv/content") {
      await route.fulfill({ status: 200, contentType: "text/tab-separated-values; charset=utf-8", body: "名称\t数值\nalpha\t1\nbeta\t2" });
    } else if (url.pathname === "/api/workspace-files/workspace-file-script/content") {
      await route.fulfill({ status: 200, contentType: "text/x-python; charset=utf-8", body: "def main():\n    print('hello')\nmain()\n" });
    } else if (url.pathname === "/api/workspace-files/workspace-file-image/content") {
      await route.fulfill({
        status: 200,
        contentType: "image/png",
        body: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
      });
    } else if (url.pathname === "/api/workspace-files/workspace-file-svg/content") {
      await route.fulfill({
        status: 200,
        contentType: "image/svg+xml",
        body: "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"240\" height=\"120\" onload=\"document.body.dataset.svgExecuted='true'\"><script>document.body.dataset.svgExecuted='true'</script><rect width=\"240\" height=\"120\" rx=\"16\" fill=\"#dbeafe\"/><text x=\"120\" y=\"68\" text-anchor=\"middle\" font-size=\"22\">安全 SVG 预览</text></svg>",
      });
    } else if (url.pathname === "/api/workspace-files/workspace-file-html/content") {
      await route.fulfill({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><head><link rel=\"stylesheet\" href=\"theme.css\"></head><body><main class=\"card\"><h1>交互页面</h1><img src=\"preview.png\" alt=\"HTML 本地图片\"><p id=\"script-status\">等待脚本</p><a href=\"details.md\">打开详情文档</a></main><script src=\"page.js\"></script></body></html>",
      });
    } else if (url.pathname === "/api/workspace-files/workspace-file-css/content") {
      await route.fulfill({ status: 200, contentType: "text/css; charset=utf-8", body: ".card{padding:32px;background:#eef5ff;color:#17365d}img{width:48px;height:48px}" });
    } else if (url.pathname === "/api/workspace-files/workspace-file-html-script/content") {
      await route.fulfill({ status: 200, contentType: "text/javascript; charset=utf-8", body: "document.querySelector('#script-status').textContent='脚本已执行';" });
    } else if (url.pathname === "/api/workspace-files/workspace-file-details/content") {
      await route.fulfill({ status: 200, contentType: "text/markdown; charset=utf-8", body: "# 详情文档\n\nHTML 内的相对链接已通过原 Agent 打开。" });
    } else if (url.pathname === `/api/conversations/${conversation.id}/compact`) {
      compactRequests.push(route.request().postDataJSON() as { clientRequestId?: string });
      compactionState = {
        id: `qa-compaction-${compactRequests.length}`,
        status: "running",
        beforeContextTokens: conversation.tokenUsage.contextTokens,
        afterContextTokens: null,
        errorCode: null,
        error: null,
        errorDismissedAt: null,
        requestedAt: now,
        startedAt: now,
        finishedAt: null,
        recoveryDeadlineAt: null,
      };
      await route.fulfill({ status: 202, json: { compaction: compactionState, dispatched: true, deduplicated: false } });
    } else if (url.pathname === `/api/conversations/${conversation.id}/compaction/error/dismiss`) {
      const request = route.request().postDataJSON() as { compactionId?: string };
      compactionDismissRequests.push(request);
      if (!compactionState || compactionState.id !== request.compactionId || compactionState.status !== "failed") {
        await route.fulfill({ status: 409, json: { error: "压缩任务已变化或没有可关闭的错误提示" } });
      } else {
        compactionState = { ...compactionState, errorDismissedAt: now };
        await route.fulfill({ status: 204 });
      }
    } else if (url.pathname === `/api/conversations/${conversation.id}`) {
      await route.fulfill({
        json: {
          conversation: conversationResponse(),
          runs: [runResponse],
          approvals: [],
          attachments: [],
          messages: [...longConversationHistory, {
            id: "qa-user-message",
            conversationId: conversation.id,
            runId: run.id,
            role: "user",
            content: run.prompt,
            revision: 1,
            complete: true,
            attachmentIds: [],
            createdAt: now,
            updatedAt: now,
          }, {
            id: "qa-agent-message",
            conversationId: conversation.id,
            runId: run.id,
            role: "assistant",
            content: markdown,
            ...(options.outputStats ? { outputStats: options.outputStats } : {}),
            revision: 4,
            complete: false,
            attachmentIds: [],
            createdAt: "2026-09-10T00:00:01.000Z",
            updatedAt: "2026-09-10T00:00:02.000Z",
          }],
          messagePage: options.paginatedHistory
            ? url.searchParams.has("beforeMessage")
              ? { hasMore: false, before: null }
              : { hasMore: true, before: "older-message-cursor" }
            : { hasMore: false, before: null },
        },
      });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: {
        data: [{
          id: "notification-1",
          notificationId: "notification-1",
          nodeId: node.id,
          nodeName: node.name,
          conversationId: conversation.id,
          conversationTitle: conversation.title,
          runId: compactionState ? null : run.id,
          compactionId: compactionState?.id ?? null,
          status: compactionState?.status ?? "completed",
          progressLabel: compactionState ? compactionState.error : "任务已完成",
          replyPreview: compactionState ? null : "这是最新回复的摘要，点击后可以直接返回对应会话。",
          unread: true,
          occurredAt: now,
        }],
        unreadCount: 1,
        nodeUnreadCounts: { [node.id]: 1 },
        policy: { limit: 200, replyPreviewCharacters: 120, readRetentionDays: 30, unreadRetentionDays: 90 },
      } });
    } else if (url.pathname === "/api/ui/presence") {
      presenceReports.push(route.request().postDataJSON() as { conversationId?: string | null; visible?: boolean });
      await route.fulfill({ status: 204 });
    } else {
      await route.fulfill({ status: 204 });
    }
  });
  return {
    presenceReports, quickSearchRequests, compactRequests, compactionDismissRequests, workspaceFileRequests,
    completeCompaction: () => {
      if (!compactionState) throw new Error("No compaction request to complete");
      compactionState = { ...compactionState, status: "completed", afterContextTokens: 80_000, finishedAt: new Date().toISOString() };
      return compactionState.id;
    },
    failCompaction: (error: string) => {
      if (!compactionState) throw new Error("No compaction request to fail");
      compactionState = { ...compactionState, status: "failed", error, finishedAt: now };
    },
  };
}

async function mockUiStream(page: Page) {
  await page.addInitScript(() => {
    const streams = new Set<EventTarget>();
    class MockEventSource extends EventTarget {
      constructor() {
        super();
        streams.add(this);
        queueMicrotask(() => this.dispatchEvent(new Event("ready")));
      }
      close() { streams.delete(this); }
    }
    Object.defineProperty(window, "EventSource", { value: MockEventSource });
    Object.assign(window, {
      emitUiUpdate: (event: unknown) => {
        for (const stream of streams) stream.dispatchEvent(new MessageEvent("update", { data: JSON.stringify(event) }));
      },
      emitSideChatUpdate: (event: unknown) => {
        for (const stream of streams) stream.dispatchEvent(new MessageEvent("side-chat", { data: JSON.stringify(event) }));
      },
    });
  });
  let revision = 1;
  return async (type: string, resourceId: string, conversationId: string | null = conversation.id) => {
    await page.evaluate((event) => {
      (window as Window & { emitUiUpdate: (event: unknown) => void }).emitUiUpdate(event);
    }, { type, revision: revision++, resourceId, conversationId });
  };
}

test("临时提问可以多开、跨设备续问并独立关闭", async ({ page, browser }) => {
  const chats = new Map<string, SideChatView>();
  const writes: string[] = [];
  const firstExpiry = Date.now() + 20 * 60_000;
  let revision = 0;
  let acceptFirstQuestion: () => void = () => {};
  const firstAccepted = new Promise<void>((resolve) => { acceptFirstQuestion = resolve; });

  async function mockDevice(device: Page) {
    await mockControlCenter(device);
    await mockUiStream(device);
    await device.route("**/api/nodes", (route) => route.fulfill({ json: { data: [{ ...node, capabilities: [CODEX_SIDE_CHAT_CAPABILITY] }] } }));
    await device.route(`**/api/conversations/${conversation.id}/side-chats**`, async (route) => {
      const url = new URL(route.request().url());
      expect(url.searchParams.has("browserId")).toBe(false);
      const [, suffix] = url.pathname.split("/side-chats");
      const [, chatId, action] = (suffix ?? "").split("/");
      if (route.request().method() === "POST" && action === "turns") {
        const { prompt, turnId, create } = route.request().postDataJSON();
        writes.push(prompt);
        if (writes.length === 1) await firstAccepted;
        const existing = chats.get(chatId);
        expect(create).toBe(!existing);
        const chat: SideChatView = existing ?? { id: chatId, inherited: true, error: null, turns: [] };
        chat.expiresAt = firstExpiry + (writes.length - 1) * 60_000;
        chat.turns.push({ id: turnId, prompt, status: "running", replies: [], truncated: false, submittedAt: Date.now() - 4_000 });
        chats.set(chatId, chat);
        revision++;
      } else if (route.request().method() === "DELETE") {
        chats.delete(chatId);
        revision++;
        await route.fulfill({ status: 204 });
        return;
      }
      await route.fulfill({ json: { instanceId: "test", revision, chats: [...chats.values()] } });
    });
    await device.route(`**/api/conversations/${conversation.id}/runs`, () => { throw new Error("临时提问进入了主会话"); });
    await device.route(`**/api/runs/${run.id}/steer`, () => { throw new Error("临时提问进入了正在运行的主任务"); });
  }

  const notify = (device: Page) => device.evaluate((conversationId) => {
    (window as Window & { emitSideChatUpdate: (event: unknown) => void }).emitSideChatUpdate({ conversationId });
  }, conversation.id);

  await mockDevice(page);
  await page.goto("/");
  await page.getByRole("button", { name: "临时提问", exact: true }).click();
  const panel = page.getByRole("complementary", { name: "临时提问" });
  const composer = panel.getByRole("textbox", { name: "临时提问内容" });
  const expiry = panel.locator("header time");
  await composer.fill("为什么选这个方案？");
  await expect(expiry).toHaveCount(0);
  await expect(panel.locator(".side-chat-composer-actions").getByText("模型和思考强度沿用主会话")).toBeVisible();
  await composer.dispatchEvent("compositionstart");
  expect(await composer.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  })))).toBe(true);
  await composer.dispatchEvent("compositionend");
  for (const properties of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(await composer.evaluate((element, properties) => element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", bubbles: true, cancelable: true, ...properties,
    })), properties)).toBe(true);
  }
  await composer.press("Shift+Enter");
  await expect(composer).toHaveValue("为什么选这个方案？\n");
  expect(writes).toHaveLength(0);
  await composer.press("Enter");
  try { await expect(panel.getByText("正在发送临时提问")).toBeVisible(); }
  finally { acceptFirstQuestion(); }
  await expect(panel.getByText("正在分析问题")).toBeVisible();
  await expect(expiry).toHaveText(/有效至 \d{2}:\d{2}/);
  await expect(expiry).toHaveAttribute("datetime", new Date(firstExpiry).toISOString());
  const first = [...chats.values()][0].turns[0];
  first.progress = "working";
  revision++;
  await notify(page);
  await expect(panel.getByText("正在调用只读工具")).toBeVisible();
  await expect(panel.getByText(/已等待 \d+ 秒/)).toBeVisible();
  await panel.getByRole("button", { name: "新提问" }).click();
  await panel.getByRole("textbox", { name: "临时提问内容" }).fill("能举一个例子吗？");
  await panel.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => writes).toEqual(["为什么选这个方案？", "能举一个例子吗？"]);
  await expect(expiry).toHaveAttribute("datetime", new Date(firstExpiry + 60_000).toISOString());
  await panel.getByRole("button", { name: "收起" }).click();
  await expect(panel).toHaveCount(0);

  first.replies = [{ id: "answer", text: "为了减少主任务的耦合。" }];
  first.status = "completed";
  revision++;
  await page.getByRole("button", { name: "临时提问", exact: true }).click();
  await panel.getByRole("button", { name: "为什么选这个方案？", exact: true }).click();
  await expect(expiry).toHaveAttribute("datetime", new Date(firstExpiry).toISOString());
  await expect(panel.getByText("为了减少主任务的耦合。")).toBeVisible();
  await panel.getByRole("button", { name: "关闭小窗 2" }).click();
  await expect(panel.getByRole("button", { name: "能举一个例子吗？", exact: true })).toHaveCount(0);
  await expect(panel.getByText("为了减少主任务的耦合。")).toBeVisible();

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, locale: "zh-CN" });
  try {
    const phonePage = await phone.newPage();
    await mockDevice(phonePage);
    await phonePage.goto("/");
    await phonePage.bringToFront();
    await phonePage.getByRole("button", { name: "临时提问", exact: true }).click();
    const phonePanel = phonePage.getByRole("complementary", { name: "临时提问" });
    await expect(phonePanel.getByText("为了减少主任务的耦合。")).toBeVisible();
    await phonePanel.getByRole("textbox", { name: "临时提问内容" }).fill("这个方案有什么限制？");
    await phonePanel.getByRole("button", { name: "发送", exact: true }).click();
    await expect(phonePanel.getByText("这个方案有什么限制？")).toBeVisible();
    await page.bringToFront();
    await notify(page);
    await expect(panel.getByText("这个方案有什么限制？")).toBeVisible();
    await expect(expiry).toHaveAttribute("datetime", new Date(firstExpiry + 2 * 60_000).toISOString());
  } finally { await phone.close(); }
  await expect(page.getByText("正在处理文件", { exact: true })).toBeVisible();
});

test("临时提问窗口可以拖动和缩放并给等宽的侧边按钮留出空间", async ({ page }, testInfo) => {
  await mockControlCenter(page);
  await mockUiStream(page);
  await page.route("**/api/nodes", (route) => route.fulfill({
    json: { data: [{ ...node, capabilities: [CODEX_SIDE_CHAT_CAPABILITY] }] },
  }));
  await page.route(`**/api/conversations/${conversation.id}/side-chats**`, (route) => route.fulfill({
    json: { instanceId: "test", revision: 0, chats: [] },
  }));
  await page.goto("/");
  const previous = page.getByRole("button", { name: "上一条用户对话" });
  const rail = page.getByRole("group", { name: "用户对话定位" });
  if (testInfo.project.name === "desktop") {
    const files = page.getByRole("button", { name: "展开本会话文件，0 个历史文件" });
    await expect(files).toBeVisible();
    const fileBox = (await files.boundingBox())!;
    const railBox = (await rail.boundingBox())!;
    const timelineBox = (await page.locator(".timeline-shell").boundingBox())!;
    expect(fileBox.width).toBe(railBox.width);
    expect(Math.abs(fileBox.y + fileBox.height / 2 - timelineBox.y - timelineBox.height / 2)).toBeLessThan(2);
    expect(railBox.y).toBeGreaterThan(fileBox.y + fileBox.height);
  }

  const open = page.getByRole("button", { name: "临时提问", exact: true });
  await open.click();
  const panel = page.getByRole("complementary", { name: "临时提问" });
  const heading = panel.getByRole("heading", { name: "临时提问" });
  const area = page.locator(".side-chat-area");
  await expect(panel.getByRole("textbox", { name: "临时提问内容" })).toBeVisible();
  const viewport = page.viewportSize()!;
  const initial = (await panel.boundingBox())!;
  expect(initial.x + initial.width).toBeLessThan((await rail.boundingBox())!.x);

  const touch = testInfo.project.use.hasTouch ? await page.context().newCDPSession(page) : null;
  async function dragTo(x: number, y: number, handle: Locator = heading) {
    const box = (await handle.boundingBox())!;
    const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (touch) {
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(x, y, { steps: 5 });
      await page.mouse.up();
    }
  }

  const titleBox = (await heading.boundingBox())!;
  await dragTo(Math.max(2, titleBox.x - 120), titleBox.y + 160);
  await expect.poll(async () => (await panel.boundingBox())!.x).toBeLessThan(initial.x - 8);
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeGreaterThan(initial.y + 24);
  await dragTo(viewport.width - 2, viewport.height - 2);
  const bounds = (await area.boundingBox())!;
  await expect.poll(async () => {
    const box = (await panel.boundingBox())!;
    return Math.abs(box.y + box.height - bounds.y - bounds.height);
  }).toBeLessThan(2);
  expect((await panel.boundingBox())!.x + initial.width).toBeLessThan((await rail.boundingBox())!.x);
  if (testInfo.project.use.hasTouch) await previous.tap();
  else await previous.click();
  await expect(page.locator(".user-dialogue-highlight")).toBeVisible();

  const bottom = (await panel.boundingBox())!.y;
  await panel.getByRole("button", { name: "收起" }).click();
  await expect(panel).toBeHidden();
  await open.click();
  await expect.poll(async () => (await panel.boundingBox())!.y).toBe(bottom);
  await heading.press("ArrowUp");
  await expect.poll(async () => (await panel.boundingBox())!.y).toBeLessThan(bottom - 20);

  const isDesktop = testInfo.project.name === "desktop";
  const beforeResize = (await panel.boundingBox())!;
  await dragTo(2, beforeResize.y + beforeResize.height / 2, panel.locator('[data-resize-edge="right"]'));
  await expect.poll(async () => (await panel.boundingBox())!.width).toBe(isDesktop ? 310 : 232);
  await dragTo(beforeResize.x + 70, 2, panel.locator('[data-resize-edge="bottom"]'));
  await expect.poll(async () => (await panel.boundingBox())!.height).toBe(isDesktop ? 280 : 248);
  const minimum = (await panel.boundingBox())!;
  expect(minimum.x).toBe(beforeResize.x);
  expect(minimum.y).toBe(beforeResize.y);

  await dragTo(2, minimum.y + minimum.height / 2, panel.locator('[data-resize-edge="left"]'));
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeGreaterThan(minimum.width + 8);
  await dragTo(minimum.x + 70, 2, panel.locator('[data-resize-edge="top"]'));
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeGreaterThan(minimum.height + 24);
  const expanded = (await panel.boundingBox())!;
  expect(expanded.x + expanded.width).toBeCloseTo(minimum.x + minimum.width, 0);
  expect(expanded.y + expanded.height).toBeCloseTo(minimum.y + minimum.height, 0);

  await dragTo(viewport.width - 2, viewport.height - 2, panel.getByRole("button", { name: "调整临时提问窗口大小" }));
  await expect.poll(async () => (await panel.boundingBox())!.width).toBeCloseTo(Math.min(760, bounds.width), 0);
  await expect.poll(async () => (await panel.boundingBox())!.height).toBeCloseTo(Math.min(760, bounds.height), 0);
  const maximum = (await panel.boundingBox())!;
  expect(maximum.x + maximum.width).toBeLessThan((await rail.boundingBox())!.x);
  await panel.getByRole("button", { name: "收起" }).click();
  await open.click();
  expect((await panel.boundingBox())!.width).toBe(maximum.width);

  await page.setViewportSize({ width: isDesktop ? viewport.width - 210 : viewport.width, height: viewport.height - 90 });
  const resized = (await panel.boundingBox())!;
  const resizedArea = (await area.boundingBox())!;
  expect(resized.y + resized.height).toBeLessThanOrEqual(resizedArea.y + resizedArea.height + 1);
  expect(resized.x + resized.width).toBeLessThan((await rail.boundingBox())!.x);
  await touch?.detach();
});

test("节点维护入口固定在节点列表顶部并支持批量更新", async ({ page }) => {
  await mockControlCenter(page, { unopenedNode: true });
  const capabilities = ["agent_maintenance_v1", "agent_update_target:linux-x64-glibc"];
  const first = { ...node, agentVersion: "0.3.33", activeRuns: 0, capabilities };
  const second = { ...first, id: "another-node", name: "另一台节点", machineId: "another-node", runtime: "claude" };
  const offline = { ...first, id: "offline-node", name: "离线节点", status: "offline" };
  await page.route("**/api/nodes", route => route.fulfill({ json: { data: [first, second, offline] } }));
  let jobs: AgentMaintenanceJob[] = [];
  await page.route("**/api/agent-maintenance", async route => {
    if (route.request().method() === "POST") {
      const { action, nodeIds } = route.request().postDataJSON() as { action: AgentMaintenanceJob["action"]; nodeIds: string[] };
      expect(action).toBe("update-agent");
      expect(nodeIds).toEqual([first.id, second.id]);
      jobs = nodeIds.map(nodeId => ({ id: `job-${nodeId}`, nodeId, action, phase: "working" }));
      await route.fulfill({ status: 202, json: { jobs } });
    } else await route.fulfill({ json: { version: "0.3.34", targets: ["linux-x64-glibc"], jobs } });
  });

  await page.goto("/");
  if ((page.viewportSize()?.width ?? 1440) <= 840) await page.getByRole("button", { name: "切换节点", exact: true }).click();
  const entry = page.getByRole("button", { name: "节点维护", exact: true });
  await expect(entry).toHaveCount(1);
  await expect(page.locator('.node-list-heading').getByRole("button", { name: "节点维护", exact: true })).toBeVisible();
  await expect(page.locator('.node-list').getByRole("button", { name: "节点维护", exact: true })).toHaveCount(0);
  await entry.click();
  const dialog = page.getByRole("dialog", { name: "节点维护" });
  const offlineRow = dialog.locator('article').filter({ hasText: '离线节点' });
  await expect(offlineRow.getByText('离线', { exact: true })).toBeVisible();
  await expect(offlineRow.getByRole('button')).toHaveCount(0);
  await expect(dialog.locator('.agent-maintenance-runtime svg')).toHaveCount(3);
  const firstRow = dialog.locator('article').filter({ hasText: first.name });
  for (const action of ['更新 Agent', '重启 Agent', '检查版本', '更新 Codex']) {
    await expect(firstRow.getByRole('button', { name: action, exact: true }).locator('svg')).toBeVisible();
  }
  expect(await dialog.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole("checkbox", { name: "全选可更新节点" }).check();
  await dialog.getByRole("button", { name: "批量更新 Agent（2）" }).click();
  await expect(dialog.getByRole("status").filter({ hasText: "已下发，等待节点回报" })).toHaveCount(2);
  const timeline = [
    { step: "queued", at: now }, { step: "working", at: now }, { step: "downloading", at: now },
  ] as const;
  jobs = jobs.map(job => job.nodeId === first.id
    ? { ...job, events: [...timeline], download: { receivedBytes: 1024, totalBytes: 4096, route: "forced-direct" } }
    : job);
  await expect(firstRow.getByRole("progressbar", { name: "Agent 安装包下载进度" })).toHaveAttribute("value", "1024");
  await expect(firstRow.getByText("1.0 KiB / 4.0 KiB · 25%")).toBeVisible();
  await expect(firstRow.getByText("直连控制中心（启动参数）")).toBeVisible();
  await firstRow.getByText("维护日志", { exact: true }).click();
  await expect(firstRow.getByRole("listitem").filter({ hasText: "等待执行" })).toBeVisible();
  jobs = jobs.map(job => job.nodeId === first.id
    ? { ...job, phase: "restarting", events: [...timeline, { step: "verifying", at: now }, { step: "restarting", at: now }] }
    : job);
  await expect(firstRow.getByRole("status")).toContainText("等待节点重新连接");
  await expect(firstRow.getByRole("progressbar")).toHaveCount(0);
  await expect(firstRow.getByRole("listitem").filter({ hasText: "正在校验安装包" })).toBeVisible();
  jobs = jobs.map(job => ({
    ...job, phase: "completed", ...(job.events ? { events: [...job.events, { step: "completed", at: now }] } : {}),
  }));
  await expect(dialog.getByRole("status").filter({ hasText: "已完成" })).toHaveCount(2);
});

test("节点未读徽标在展开和收起侧边栏时都可见", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "侧边栏折叠仅在桌面验证");
  const emitUpdate = await mockUiStream(page);
  await mockControlCenter(page, { unopenedNode: true });
  await page.route(`**/api/node-tools/nodes/${node.id}/info`, async (route) => {
    await route.fulfill({ json: { online: true, terminal: true, files: true } });
  });
  let unreadCount = 12;
  await page.route("**/api/task-center", async (route) => {
    await route.fulfill({ json: { data: [], unreadCount, nodeUnreadCounts: unreadCount ? { [node.id]: unreadCount } : {} } });
  });
  await page.goto("/");
  const badge = page.locator(".node-unread-badge");
  await expect(badge).toBeVisible();
  await expect(badge).toHaveText("9+");
  await expect(badge).toHaveAttribute("aria-label", "12 个未读会话");
  await expect(page.getByRole("button", { name: "终端操作", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "节点文件", exact: true })).toBeVisible();
  const terminalButton = page.getByRole("button", { name: "终端操作", exact: true });
  const filesButton = page.getByRole("button", { name: "节点文件", exact: true });
  await expect(terminalButton).toBeEnabled(); await expect(filesButton).toBeEnabled();
  const terminalBounds = await terminalButton.boundingBox(); const filesBounds = await filesButton.boundingBox();
  expect(Math.abs(terminalBounds!.width - filesBounds!.width)).toBeLessThan(1);
  expect(terminalBounds!.y).toBe(filesBounds!.y); expect(terminalBounds!.height).toBe(filesBounds!.height);
  await page.screenshot({ path: "test-results/node-tool-buttons.png" });
  await page.getByRole("button", { name: "折叠节点栏" }).click();
  await expect(badge).toBeVisible();
  await expect(page.getByRole("button", { name: "终端操作", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "节点文件", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "展开节点栏" }).click();
  await expect(badge).toBeVisible();
  await expect(page.getByRole("button", { name: "终端操作", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "节点文件", exact: true })).toBeVisible();
  unreadCount = 0;
  await emitUpdate("notification.updated", "all", null);
  await expect(badge).toHaveCount(0);
});

test("当前会话通知自动已读且节点运行数随事件更新", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "通知和节点事件在桌面项目验证一次");
  const emitUpdate = await mockUiStream(page);
  await mockControlCenter(page);
  let activeRuns = 0;
  let unread = false;
  let readRequests = 0;
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, activeRuns }] } });
  });
  await page.route("**/api/task-center", async (route) => {
    await route.fulfill({ json: {
      data: [{
        id: "notification-1", notificationId: "notification-1", nodeId: node.id, nodeName: node.name,
        conversationId: conversation.id, conversationTitle: conversation.title,
        runId: run.id, status: "completed", progressLabel: "任务已完成",
        replyPreview: "已完成", unread, occurredAt: now,
      }],
      unreadCount: unread ? 1 : 0,
      nodeUnreadCounts: unread ? { [node.id]: 1 } : {},
    } });
  });
  await page.route(`**/api/conversations/${conversation.id}/read`, async (route) => {
    readRequests += 1;
    const changed = unread;
    unread = false;
    await route.fulfill({ status: 204 });
    if (changed) await emitUpdate("notification.updated", "notification-1");
  });

  await page.goto("/");
  await expect(page.locator(".node-load")).toHaveText("0/3");
  activeRuns = 1;
  await emitUpdate("node.updated", node.id);
  await expect(page.locator(".node-load")).toHaveText("1/3");
  await page.locator(".conversation-card").click();
  await expect.poll(() => readRequests).toBe(1);
  unread = true;
  await emitUpdate("notification.created", "notification-1");
  await expect.poll(() => readRequests).toBe(2);
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);

  await page.locator(".node-footer").getByRole("button", { name: /任务中心/ }).click();
  unread = true;
  await emitUpdate("notification.created", "notification-1");
  await expect(page.getByRole("main", { name: "全局任务中心" })).toContainText("1 个未读会话");
  expect(readRequests).toBe(2);
  await page.locator(".node-card").click();
  await expect.poll(() => readRequests).toBe(3);
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);
  activeRuns = 0;
  await emitUpdate("node.updated", node.id);
  await expect(page.locator(".node-load")).toHaveText("0/3");
});

test("会话栏标记未读联动红点、前置和消息中心，进入后一起清除", async ({ page }, testInfo) => {
  test.skip(!["desktop", "mobile", "compact-mobile"].includes(testInfo.project.name), "在桌面和手机验证会话操作");
  const emitUpdate = await mockUiStream(page);
  await mockControlCenter(page, { idleConversation: true });
  const other = { ...conversation, id: "qa-other", title: "等待回看的会话", latestRunStatus: "completed", updatedAt: "2026-09-01T00:00:00.000Z" };
  let unread = false;
  let hasReminder = false;
  let unreadRequests = 0;
  await page.route("**/api/conversations?**", async (route) => {
    const entries = [
      { ...conversation, unread: false, unreadAt: null },
      { ...other, unread, unreadAt: unread ? now : null },
    ];
    await route.fulfill({ json: { data: unread ? entries.reverse() : entries, total: 2, nextCursor: null } });
  });
  await page.route("**/api/task-center", async (route) => {
    await route.fulfill({ json: {
      data: hasReminder ? [{
        id: "conversation:qa-other", notificationId: "conversation:qa-other",
        nodeId: node.id, nodeName: node.name, conversationId: other.id, conversationTitle: other.title,
        runId: null, status: "completed", progressLabel: "任务已完成", replyPreview: "之前的回复",
        unread, manualUnread: unread, manualUnreadAt: unread ? now : null, attentionAt: now, occurredAt: other.updatedAt,
      }] : [],
      unreadCount: unread ? 1 : 0, nodeUnreadCounts: unread ? { [node.id]: 1 } : {},
    } });
  });
  await page.route("**/api/conversations/qa-other/unread", async (route) => {
    unreadRequests += 1;
    const changed = !unread;
    unread = true;
    hasReminder = true;
    await route.fulfill({ json: { changed } });
    if (changed) await emitUpdate("notification.unread", other.id, other.id);
  });
  await page.route("**/api/conversations/qa-other/read", async (route) => {
    const changed = unread;
    unread = false;
    await route.fulfill({ status: 204 });
    if (changed) await emitUpdate("notification.updated", other.id, other.id);
  });
  await page.route(/\/api\/conversations\/qa-other(?:\?.*)?$/, async (route) => {
    await route.fulfill({ json: { conversation: { ...other, unread, unreadAt: unread ? now : null }, runs: [], messages: [], approvals: [], attachments: [], messagePage: { hasMore: false, before: null } } });
  });
  await page.goto("/");
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  if (testInfo.project.name !== "desktop") await page.getByRole("button", { name: "打开历史会话" }).click();
  await page.getByRole("button", { name: `会话操作 ${conversation.title}`, exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "标记未读" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: `会话操作 ${other.title}`, exact: true }).click();
  await page.getByRole("menuitem", { name: "标记未读" }).click();
  const otherRow = page.locator(".conversation-row").filter({ hasText: other.title });
  await expect(otherRow.locator(".conversation-unread-dot")).toBeVisible();
  await expect(page.locator(".conversation-card").first()).toContainText(other.title);
  await expect(page.locator(".node-unread-badge")).toHaveText("1");
  expect(unreadRequests).toBe(1);
  await otherRow.locator(".conversation-card").click();
  await expect(page.locator(".chat-title strong")).toHaveText(other.title);
  await expect(page.locator(".conversation-unread-dot")).toHaveCount(0);
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);
  const openTasks = () => testInfo.project.name === "desktop"
    ? page.locator(".node-footer").getByRole("button", { name: /任务中心/ })
    : page.locator(".mobile-toolbar").getByRole("button", { name: "消息中心" });
  await openTasks().click();
  await expect(page.locator(".task-center-item")).toHaveCount(1);
  await expect(page.locator(".task-center-page")).toContainText("全部已读");
  await expect(page.getByRole("button", { name: "标为未读" })).toHaveCount(0);
});

test("已读响应立即清除红点且延迟的旧查询不能恢复未读", async ({ page }, testInfo) => {
  test.skip(!["desktop", "mobile", "compact-mobile"].includes(testInfo.project.name), "在桌面和手机验证已读联动");
  const emitUpdate = await mockUiStream(page);
  await mockControlCenter(page, { unopenedNode: true, idleConversation: true });
  let unread = true;
  let revision = 10;
  let delayQueries = false;
  let pendingQueries = 0;
  let releaseQueries!: () => void;
  const barrier = new Promise<void>((resolve) => { releaseQueries = resolve; });
  await page.route("**/api/conversations?**", async (route) => {
    const snapshot = { data: [{ ...conversation, unread, unreadAt: unread ? now : null }], total: 1, nextCursor: null, revision };
    if (delayQueries) { pendingQueries += 1; await barrier; }
    await route.fulfill({ json: snapshot });
  });
  await page.route("**/api/task-center", async (route) => {
    const snapshot = {
      data: [{ id: "conversation:qa-conversation", conversationId: conversation.id, conversationTitle: conversation.title,
        nodeId: node.id, nodeName: node.name, runId: run.id, status: "completed", replyPreview: "已完成",
        unread, manualUnread: unread, manualUnreadAt: unread ? now : null, attentionAt: now, occurredAt: now }],
      unreadCount: unread ? 1 : 0, nodeUnreadCounts: unread ? { [node.id]: 1 } : {}, revision,
    };
    if (delayQueries) { pendingQueries += 1; await barrier; }
    await route.fulfill({ json: snapshot });
  });
  await page.route(`**/api/conversations/${conversation.id}/read`, async (route) => {
    unread = false;
    revision = 11;
    // Deliberately send no SSE event: the write response alone must clear dots.
    await route.fulfill({ json: { changed: true, conversationId: conversation.id, unread: false, unreadAt: null,
      manualUnreadAt: null, unreadCount: 0, nodeUnreadCounts: {}, revision } });
  });
  await page.goto("/");
  await expect(page.locator(".node-unread-badge")).toHaveText("1");
  await expect(page.locator(".conversation-unread-dot")).toHaveCount(1);
  delayQueries = true;
  await emitUpdate("run.updated", run.id);
  await expect.poll(() => pendingQueries).toBe(2);
  await page.locator(".conversation-card").click();
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);
  await expect(page.locator(".conversation-unread-dot")).toHaveCount(0);
  const oldTasks = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/task-center");
  const oldConversations = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/conversations");
  releaseQueries();
  await Promise.all([oldTasks, oldConversations]);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);
  await expect(page.locator(".conversation-unread-dot")).toHaveCount(0);
});

test("当前会话在途已读合并重复提醒并补读之后到达的新提醒", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "在途已读竞态在桌面验证一次");
  await mockUiStream(page);
  await mockControlCenter(page, { unopenedNode: true, idleConversation: true });
  let readRequests = 0;
  let releaseRead!: () => void;
  const barrier = new Promise<void>((resolve) => { releaseRead = resolve; });
  await page.route(`**/api/conversations/${conversation.id}/read`, async (route) => {
    readRequests += 1;
    const revision = readRequests === 1 ? 11 : 13;
    if (readRequests === 1) await barrier;
    await route.fulfill({ json: { changed: true, conversationId: conversation.id, unread: false, unreadAt: null,
      manualUnreadAt: null, unreadCount: 0, nodeUnreadCounts: {}, revision } });
  });
  await page.goto("/");
  await page.locator(".conversation-card").click();
  await expect.poll(() => readRequests).toBe(1);
  const emitReminder = (revision: number) => page.evaluate((event) => {
    (window as Window & { emitUiUpdate: (event: unknown) => void }).emitUiUpdate(event);
  }, { type: "notification.created", revision, resourceId: "reminder", conversationId: conversation.id });
  await emitReminder(10);
  expect(readRequests).toBe(1);
  await emitReminder(12);
  expect(readRequests).toBe(1);
  releaseRead();
  await expect.poll(() => readRequests).toBe(2);
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);
});

test("全部已读直接更新列表且已读事件提前合并进度刷新", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "刷新窗口在桌面项目验证一次");
  const emitUpdate = await mockUiStream(page);
  await mockControlCenter(page, { unopenedNode: true, idleConversation: true });
  let unread = true;
  let revision = 10;
  let taskQueries = 0;
  let conversationQueries = 0;
  await page.route("**/api/conversations?**", async (route) => {
    conversationQueries += 1;
    await route.fulfill({ json: { data: [{ ...conversation, unread, unreadAt: unread ? now : null }], total: 1, nextCursor: null, revision } });
  });
  await page.route("**/api/task-center", async (route) => {
    taskQueries += 1;
    await route.fulfill({ json: {
      data: [{ id: "conversation:qa-conversation", conversationId: conversation.id, conversationTitle: conversation.title,
        nodeId: node.id, nodeName: node.name, runId: run.id, status: "completed", replyPreview: "已完成",
        unread, manualUnread: unread, manualUnreadAt: unread ? now : null, attentionAt: now, occurredAt: now }],
      unreadCount: unread ? 1 : 0, nodeUnreadCounts: unread ? { [node.id]: 1 } : {}, revision,
    } });
  });
  await page.route("**/api/notifications/read-all", async (route) => {
    unread = false;
    revision = 11;
    await route.fulfill({ json: { changed: true, conversationId: null, unread: false, unreadAt: null,
      manualUnreadAt: null, unreadCount: 0, nodeUnreadCounts: {}, revision } });
  });
  await page.goto("/");
  await page.locator(".node-footer").getByRole("button", { name: /任务中心/ }).click();
  await expect(page.locator(".task-center-page")).toContainText("1 个未读会话");
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  const initialTasks = taskQueries;
  const initialConversations = conversationQueries;
  await emitUpdate("run.progress", run.id);
  await page.getByRole("button", { name: "全部标为已读" }).click();
  await expect(page.locator(".node-unread-badge")).toHaveCount(0);
  await expect(page.locator(".conversation-unread-dot")).toHaveCount(0);
  await expect(page.locator(".task-center-page")).toContainText("全部已读");
  expect(taskQueries).toBe(initialTasks);
  await emitUpdate("notification.updated", "all", null);
  await page.clock.runFor(100);
  await expect.poll(() => taskQueries).toBe(initialTasks + 1);
  await expect.poll(() => conversationQueries).toBe(initialConversations + 1);
  await page.clock.runFor(1600);
  expect(taskQueries).toBe(initialTasks + 1);
  expect(conversationQueries).toBe(initialConversations + 1);
});

test("大文件、目录和读取失败提示直接给出节点文件入口", async ({ page }) => {
  await mockControlCenter(page);
  await page.route(`**/api/conversations/${conversation.id}/workspace-files`, route => {
    const requested = route.request().postDataJSON().path;
    if (requested.endsWith("large.bin")) return route.fulfill({ status: 413, contentType: "text/html", body: "<h1>Payload Too Large</h1>" });
    if (requested === "目录") return route.fulfill({ status: 422, json: { code: "not_file", error: "目标路径不是普通文件" } });
    return route.fulfill({ status: 502, json: { code: "read_failed", error: "Agent 读取失败" } });
  });
  for (const [relativePath, title] of [["./输出/large.bin", "文件过大"], ["目录", "目标不是文件"], ["output.txt", "文件读取失败"]] as const) {
    const parameters = new URLSearchParams({ conversationId: conversation.id, path: relativePath });
    await page.goto(`/workspace-files/opening?${parameters}`);
    const failure = page.getByRole("alert");
    await expect(failure.getByRole("heading", { name: title })).toBeVisible();
    const targetPath = `${node.workspaces[0]!.path}/${relativePath.replace(/^\.\//u, "")}`;
    await expect(failure.locator("code")).toHaveText(targetPath);
    await expect(failure.getByRole("link", { name: "前往节点文件" })).toHaveAttribute("href", `/nodes/${node.id}/files#${new URLSearchParams({ path: targetPath })}`);
    await expect(page.getByRole("dialog")).toHaveCount(0);
  }
});

test("对话本地链接由当前 Agent 读取并在新标签页支持相对 TSV 预览", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "文件预览行为在桌面项目验证一次");
  const { workspaceFileRequests } = await mockControlCenter(page);
  await page.addInitScript(() => localStorage.setItem("controller-center:theme", "dark"));
  await page.goto("/");

  const externalLink = page.getByRole("link", { name: "访问外部文档" });
  await expect(externalLink).toHaveAttribute("href", "https://example.com/docs");
  await expect(externalLink).toHaveAttribute("target", "_blank");
  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开本地报告" }).click();
  const preview = await popupPromise;
  await expect(preview).toHaveURL(/\/workspace-files\/opening\?/u);
  await expect(preview.getByRole("status")).toContainText("正在读取文件");
  await expect(preview).toHaveURL(/\/workspace-files\/workspace-file-markdown(?:[?#]|$)/u);
  await expect(preview.getByRole("heading", { name: "report.md" })).toBeVisible();
  await expect(preview.getByRole("heading", { name: "Agent 报告" })).toBeVisible();
  await expect(preview.getByRole("heading", { name: "本次处理" })).toHaveAttribute("id", "cc-md-本次处理");
  const documentAnchor = preview.getByRole("link", { name: "跳到本次处理" });
  await expect(documentAnchor).toHaveAttribute("href", `#cc-md-${encodeURIComponent("本次处理")}`);
  await expect(documentAnchor).not.toHaveAttribute("target", "_blank");
  await expect(preview.getByLabel("文件信息")).toContainText("Markdown");
  await expect(preview.getByText("安全原生 HTML")).toBeVisible();
  await expect(preview.locator("script[data-unsafe-script]")).toHaveCount(0);
  const taskCheckboxes = preview.locator(".markdown-content .task-list-item input[type=checkbox]");
  await expect(taskCheckboxes).toHaveCount(2);
  await expect(taskCheckboxes.first()).toBeChecked();
  await expect(taskCheckboxes.first()).toHaveCSS("width", "15px");
  await expect(taskCheckboxes.first()).toHaveCSS("height", "15px");
  await expect(preview.locator(".markdown-content .task-list-item").first()).toHaveCSS("list-style-type", "none");
  await expect(preview.getByRole("img", { name: "Agent 生成的预览图" })).toBeVisible();
  await expect(preview.getByRole("img", { name: "外部图片" })).toBeVisible();
  await expect(preview.locator(".mermaid-diagram svg")).toBeVisible();
  expect(workspaceFileRequests.findLast((request) => request.path === "preview.png")).toEqual({
    path: "preview.png",
    baseFileId: "workspace-file-markdown",
    recordHistory: false,
  });
  const previewColors = await preview.locator(".workspace-file-page").evaluate((pageElement) => ({
    canvas: getComputedStyle(pageElement).backgroundColor,
    panel: getComputedStyle(document.querySelector(".workspace-file-content")!).backgroundColor,
  }));
  expect(previewColors).toEqual({ canvas: "rgb(20, 27, 38)", panel: "rgb(26, 33, 45)" });
  await preview.screenshot({ path: "/tmp/controller-center-file-preview-markdown.png", fullPage: true });
  const previewLayout = await preview.locator(".workspace-file-viewer").evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return {
      left: bounds.left,
      top: bounds.top,
      width: bounds.width,
      height: bounds.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  expect(previewLayout.left).toBe(0);
  expect(previewLayout.top).toBe(0);
  expect(previewLayout.width).toBe(previewLayout.viewportWidth);
  expect(previewLayout.height).toBe(previewLayout.viewportHeight);
  expect(workspaceFileRequests[0]).toEqual({ path: "/home/ubuntu/documents/report.md" });

  const fileRail = page.getByRole("button", { name: "展开本会话文件，1 个历史文件" });
  await expect(fileRail).toBeVisible();
  await fileRail.click();
  const filePanel = page.getByRole("complementary", { name: "本会话文件" });
  await expect(filePanel).toBeVisible();
  await expect(filePanel).toContainText("report.md");
  await page.screenshot({ path: "/tmp/controller-center-files-desktop.png", fullPage: true });
  const reopenPromise = page.waitForEvent("popup");
  await filePanel.locator(".conversation-file-open").click();
  const reopenedPreview = await reopenPromise;
  await expect(reopenedPreview).toHaveURL(/\/workspace-files\/workspace-file-markdown(?:[?#]|$)/u);
  await reopenedPreview.close();
  expect(workspaceFileRequests.filter((request) => request.path === "/home/ubuntu/documents/report.md")).toHaveLength(2);
  await filePanel.getByRole("button", { name: "删除 report.md 的查看记录" }).click();
  await expect(filePanel).toContainText("还没有添加文件");

  await filePanel.locator(".conversation-files-add-toggle").click();
  const pathInput = filePanel.getByLabel("Agent 文件路径");
  await page.screenshot({ path: "/tmp/controller-center-files-add-desktop.png", fullPage: true });
  await pathInput.fill("https://example.com/task.py");
  await filePanel.locator(".conversation-files-add-form").getByRole("button", { name: "添加" }).click();
  await expect(filePanel.locator(".conversation-files-add-form").getByRole("alert")).toHaveText("请输入 Agent 本地文件路径，而不是网页地址");
  await pathInput.fill("/home/ubuntu/documents/task.py");
  const pageCountBeforeAdd = page.context().pages().length;
  await filePanel.locator(".conversation-files-add-form").getByRole("button", { name: "添加" }).click();
  await expect(filePanel.locator(".conversation-files-add-form").getByRole("button", { name: "验证中" })).toBeDisabled();
  await expect(filePanel.locator(".conversation-file-row").first()).toContainText("task.py");
  await expect(filePanel.locator(".conversation-files-add-form")).toHaveCount(0);
  expect(page.context().pages()).toHaveLength(pageCountBeforeAdd);
  expect(workspaceFileRequests.findLast((request) => request.path === "/home/ubuntu/documents/task.py")).toEqual({ path: "/home/ubuntu/documents/task.py" });

  const nestedPopupPromise = preview.waitForEvent("popup");
  await preview.getByRole("link", { name: "打开相对表格" }).click();
  const nestedPreview = await nestedPopupPromise;
  await expect(preview).toHaveURL(/\/workspace-files\/workspace-file-markdown(?:[?#]|$)/u);
  await expect(nestedPreview).toHaveURL(/\/workspace-files\/workspace-file-tsv(?:[?#]|$)/u);
  await expect(nestedPreview.getByRole("cell", { name: "alpha" })).toBeVisible();
  await expect(nestedPreview.getByRole("cell", { name: "2" })).toBeVisible();
  await expect(nestedPreview.getByRole("rowheader", { name: "1" })).toBeVisible();
  await expect(nestedPreview.getByRole("rowheader", { name: "2" })).toBeVisible();
  await expect(nestedPreview.locator(".workspace-file-table-summary")).toHaveText("2 条记录 · 2 个字段");
  await nestedPreview.screenshot({ path: "/tmp/controller-center-file-preview-tsv.png", fullPage: true });
  expect(workspaceFileRequests.findLast((request) => request.path === "data.tsv")).toEqual({ path: "data.tsv", baseFileId: "workspace-file-markdown" });
  await nestedPreview.close();
  await expect(preview.locator(".workspace-file-content")).toHaveClass(/workspace-file-content-document/u);

  const missingPopupPromise = preview.waitForEvent("popup");
  await preview.getByRole("link", { name: "打开不存在文件" }).click();
  const missingPreview = await missingPopupPromise;
  await expect(missingPreview.getByRole("heading", { name: "文件不存在" })).toBeVisible();
  await expect(missingPreview.getByRole("alert")).toContainText("missing.md");
  await expect(missingPreview.locator(".workspace-file-failure-path code")).toHaveText("/home/ubuntu/documents/missing.md");
  await expect(missingPreview.getByRole("link", { name: "前往节点文件" })).toHaveAttribute("href",
    `/nodes/${node.id}/files#${new URLSearchParams({ path: "/home/ubuntu/documents" })}`);
  await expect(preview.locator(".workspace-file-content")).toHaveClass(/workspace-file-content-document/u);
  await expect(preview.locator(".workspace-file-error")).toHaveCount(0);
  await missingPreview.close();

  const oversizedPopupPromise = preview.waitForEvent("popup");
  await preview.getByRole("link", { name: "打开过大文件" }).click();
  const oversizedPreview = await oversizedPopupPromise;
  const downloadError = oversizedPreview.getByRole("alert");
  await expect(downloadError.getByRole("heading", { name: "文件过大" })).toBeVisible();
  await expect(downloadError).toContainText("8 MiB");
  await expect(downloadError.locator(".workspace-file-failure-path code")).toHaveText("/home/ubuntu/documents/实际目录/large #?.bin");
  await expect(oversizedPreview).toHaveURL(/\/workspace-files\/opening\?/u);
  await oversizedPreview.route(`**/api/node-tools/nodes/${node.id}/info`, route => route.fulfill({ json: { online: true, terminal: true, files: true } }));
  await downloadError.getByRole("link", { name: "前往节点文件" }).click();
  await expect(oversizedPreview).toHaveURL(url => url.pathname === `/nodes/${node.id}/files`
    && new URLSearchParams(url.hash.slice(1)).get("path") === "/home/ubuntu/documents/实际目录/large #?.bin");
  await expect(preview.locator(".workspace-file-content")).toHaveClass(/workspace-file-content-document/u);
  await oversizedPreview.close();

  const locationReference = page.getByRole("link", { name: "/home/ubuntu/documents/task.py:2" });
  await expect(locationReference).toBeVisible();
  await expect(page.getByRole("link", { name: "/home/ubuntu/documents/task.py:3," })).toHaveClass(/local-file-reference/u);
  const locatedPopupPromise = page.waitForEvent("popup");
  await locationReference.click();
  const locatedPreview = await locatedPopupPromise;
  await expect.poll(() => workspaceFileRequests.at(-1)).toEqual({ path: "/home/ubuntu/documents/task.py" });
  await expect(locatedPreview).toHaveURL(/\/workspace-files\/workspace-file-script\?line=2#fullPath=/u);
  await expect(locatedPreview.locator(".workspace-file-location")).toContainText("第 2 行");
  await expect(locatedPreview.locator("#workspace-source-line-2")).toHaveText("2");
  await expect(locatedPreview.locator("#workspace-source-line-2")).toHaveCSS("animation-name", "workspace-source-target-flash");
  expect(workspaceFileRequests.findLast((request) => request.path === "/home/ubuntu/documents/task.py")).toEqual({ path: "/home/ubuntu/documents/task.py" });
  await locatedPreview.close();

  const scriptPopupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开脚本" }).click();
  const scriptPreview = await scriptPopupPromise;
  await expect(scriptPreview).toHaveURL(/\/workspace-files\/workspace-file-script(?:[?#]|$)/u);
  await expect(scriptPreview.locator(".code-line-numbers")).toHaveText("1\n2\n3");
  const sourceLayout = await scriptPreview.locator(".workspace-file-content-source").evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    const codeStyle = getComputedStyle(element.querySelector(".code-block-content")!);
    return {
      left: bounds.left,
      right: window.innerWidth - bounds.right,
      width: bounds.width,
      viewportWidth: window.innerWidth,
      fontSize: codeStyle.fontSize,
      lineHeight: codeStyle.lineHeight,
    };
  });
  expect(Math.abs(sourceLayout.left - sourceLayout.right)).toBeLessThanOrEqual(2);
  expect(sourceLayout.width).toBeGreaterThanOrEqual(959);
  expect(sourceLayout.width).toBeLessThan(sourceLayout.viewportWidth);
  expect(sourceLayout.fontSize).toBe("13px");
  expect(Number.parseFloat(sourceLayout.lineHeight)).toBeGreaterThanOrEqual(22);
  await scriptPreview.screenshot({ path: "/tmp/controller-center-file-preview-script.png", fullPage: true });
  await scriptPreview.close();

  await filePanel.getByRole("button", { name: "折叠文件侧边栏" }).click();
  await page.evaluate(() => { window.open = () => null; });
  const imageLink = page.getByRole("link", { name: "查看 Agent 图片：生成的封面" });
  await expect(imageLink).toHaveAttribute("href", /^\/workspace-files\/opening\?/u);
  const imagePopupPromise = page.waitForEvent("popup");
  await imageLink.click();
  const imagePreview = await imagePopupPromise;
  await expect(imagePreview).toHaveURL(/\/workspace-files\/workspace-file-image(?:[?#]|$)/u);
  await expect(imagePreview.getByRole("img", { name: "preview.png" })).toBeVisible();
  expect(await imagePreview.evaluate(() => window.opener === null)).toBe(true);
  expect(workspaceFileRequests.findLast((request) => request.path === "/home/ubuntu/documents/preview.png")).toEqual({
    path: "/home/ubuntu/documents/preview.png",
  });
  await expect(page.locator(".timeline .run-error")).toHaveCount(0);
  const imageClosed = imagePreview.waitForEvent("close");
  await imagePreview.getByRole("button", { name: "关闭文件预览" }).click({ noWaitAfter: true }).catch((error) => {
    if (!imagePreview.isClosed()) throw error;
  });
  await imageClosed;
});

test("HTML 文件使用全屏隔离网页并加载本地样式脚本图片", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "HTML 网页预览行为在桌面项目验证一次");
  const { workspaceFileRequests } = await mockControlCenter(page);
  await page.goto("/workspace-files/workspace-file-html?line=2");

  await expect(page.locator(".workspace-file-viewer-html")).toBeVisible();
  await expect(page.locator(".workspace-file-content-source")).toHaveCount(0);
  await expect(page.locator(".workspace-file-brand")).toContainText("interactive.html");
  await expect(page.locator(".workspace-file-html")).toHaveAttribute("sandbox", /allow-scripts/u);
  await expect(page.locator(".workspace-file-html")).not.toHaveAttribute("sandbox", /allow-same-origin/u);
  const frame = page.frameLocator(".workspace-file-html");
  await expect(frame.getByRole("heading", { name: "交互页面" })).toBeVisible();
  await expect(frame.getByText("脚本已执行")).toBeVisible();
  await expect(frame.getByRole("img", { name: "HTML 本地图片" })).toBeVisible();
  await expect(frame.locator(".card")).toHaveCSS("background-color", "rgb(238, 245, 255)");

  const layout = await page.locator(".workspace-file-viewer-html").evaluate((viewer) => {
    const header = viewer.querySelector(":scope > header")!.getBoundingClientRect();
    const iframe = viewer.querySelector("iframe")!.getBoundingClientRect();
    return {
      headerHeight: header.height,
      iframeWidth: iframe.width,
      iframeHeight: iframe.height,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
    };
  });
  expect(layout.headerHeight).toBeLessThanOrEqual(100);
  expect(layout.iframeWidth).toBe(layout.viewportWidth);
  expect(layout.iframeHeight).toBeGreaterThanOrEqual(layout.viewportHeight - layout.headerHeight - 1);

  for (const resourcePath of ["theme.css", "page.js", "preview.png"]) {
    expect(workspaceFileRequests.findLast((request) => request.path === resourcePath)).toMatchObject({
      path: resourcePath,
      baseFileId: "workspace-file-html",
      recordHistory: false,
    });
  }

  const popupPromise = page.waitForEvent("popup");
  await frame.getByRole("link", { name: "打开详情文档" }).click();
  const detailsPreview = await popupPromise;
  await expect(detailsPreview).toHaveURL(/\/workspace-files\/workspace-file-details(?:[?#]|$)/u);
  await expect(detailsPreview.getByRole("heading", { name: "详情文档" })).toBeVisible();
  expect(workspaceFileRequests.findLast((request) => request.path === "details.md")).toEqual({
    path: "details.md",
    baseFileId: "workspace-file-html",
  });
  await detailsPreview.close();
});

async function mockPathClipboard(page: Page) {
  await page.context().addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => {
      (window as unknown as { pathClipboard: string }).pathClipboard = text;
    } } });
  });
}

async function expectCopiedPath(page: Page, path: string) {
  await expect(page.locator(".workspace-file-path code")).toHaveText(path);
  const copy = page.getByRole("button", { name: "复制完整路径" });
  await copy.click();
  await expect(copy).toHaveText("已复制");
  expect(await page.evaluate(() => (window as unknown as { pathClipboard: string }).pathClipboard)).toBe(path);
}

test("文件路径在成功、内容读取失败和预览过期后仍可展示复制", async ({ page }) => {
  await mockControlCenter(page);
  await mockPathClipboard(page);
  const path = "/home/ubuntu/documents/task.py";
  await page.goto("/workspace-files/workspace-file-script?line=2");
  await expect(page.locator("#workspace-source-line-2")).toHaveText("2");
  await expectCopiedPath(page, path);
  expect(new URLSearchParams(new URL(page.url()).hash.slice(1)).get("fullPath")).toBe(path);
  expect(new URL(page.url()).searchParams.get("line")).toBe("2");
  await page.evaluate(() => { window.location.hash = "document-section"; });

  await page.route("**/api/workspace-files/workspace-file-script/content", (route) => route.fulfill({
    status: 503, json: { error: "读取文件内容失败" },
  }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("读取文件内容失败");
  await expectCopiedPath(page, path);

  await page.route("**/api/workspace-files/workspace-file-script", (route) => route.fulfill({
    status: 404, json: { error: "文件预览已经失效，请从对话中重新打开" },
  }));
  await page.reload();
  await expect(page.getByRole("alert")).toContainText("文件预览已经失效");
  await expectCopiedPath(page, path);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("对话气泡内预览和下载附件，加载时可复制节点缓存路径，历史附件过期后显示状态", async ({ page }, testInfo) => {
  await mockControlCenter(page, { idleConversation: true });
  await mockPathClipboard(page);
  const runtime = testInfo.project.name.endsWith("mobile") ? "claude" : "codex";
  await page.route("**/api/nodes", (route) => route.fulfill({ json: { data: [{ ...node, runtime }] } }));
  const text = "<script>附件内容按纯文本显示</script>\n第二行";
  const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
  const attachment = (id: string, name: string, mediaType: string, size: number, expiresAt: string) => ({
    id, name, mediaType, size, receivedSize: size, expiresAt, conversationId: conversation.id,
    messageClientId: "attachment-message-test", status: "consumed", sha256: null, createdAt: now,
  });
  const available = new Date(Date.now() + 36.5 * 60 * 60_000).toISOString();
  const reportName = "较长的附件名称".repeat(8);
  const report = attachment("report", `${reportName} #测试.md`, "text/markdown", Buffer.byteLength(text), available);
  const picture = attachment("picture", "图片.png", "image/png", image.length, new Date(Date.now() + 30 * 60_000).toISOString());
  const expired = attachment("expired", "旧文件.txt", "text/plain", 10, now);
  const stale = attachment("stale", "刚过期.txt", "text/plain", 10, available);
  const routePrefix = `/api/conversations/${conversation.id}`;
  await page.route(new RegExp(`${routePrefix}(?:\\?.*)?$`, "u"), (route) => route.fulfill({ json: {
    conversation: { ...conversation, latestRunStatus: "completed" }, runs: [], approvals: [],
    messages: [{ id: "sent-attachments", conversationId: conversation.id, runId: null,
      role: "user", content: "看看这些附件。", revision: 1, complete: true,
      attachmentIds: [report.id, picture.id, expired.id, "already-cleaned", stale.id], createdAt: now, updatedAt: now }],
    messagePage: { hasMore: false, before: null }, attachments: [report, picture, expired, stale],
  } }));
  const preview = Promise.withResolvers<void>();
  await page.route(`**${routePrefix}/attachments/${report.id}/content`, async (route) => {
    await preview.promise;
    await route.fulfill({ contentType: "application/octet-stream", body: text });
  });
  await page.route(`**${routePrefix}/attachments/${picture.id}/content`, (route) => route.fulfill({ contentType: "application/octet-stream", body: image }));
  await page.route(`**${routePrefix}/attachments/${stale.id}/content`, (route) => route.fulfill({ status: 410, json: { error: "附件已过期" } }));
  await page.goto("/");
  const bubble = page.locator(".timeline-user").filter({ hasText: "看看这些附件。" });
  await expect(bubble.getByText("附件已过期", { exact: true })).toHaveCount(2);
  const reportButton = bubble.getByRole("button", { name: report.name, exact: true });
  await expect(reportButton).toBeVisible();
  expect(await reportButton.evaluate((button) => button.getBoundingClientRect().right <= button.closest("article")!.getBoundingClientRect().right)).toBe(true);
  await reportButton.click();
  const dialog = page.getByRole("dialog", { name: report.name, exact: true });
  const directory = runtime === "claude" ? "runtimes/claude/attachments" : "attachments";
  const cachePath = `~/.controller-center-agent/${directory}/report-${reportName} _测试.md`;
  try {
    await expect(dialog.getByText("正在读取附件…")).toBeVisible();
    await expect(dialog.getByText("网页附件 1 天 12 小时后过期", { exact: true })).toHaveAttribute("datetime", available);
    await expect(dialog.getByRole("textbox", { name: "节点缓存路径" })).toHaveValue(cachePath);
    await dialog.getByRole("button", { name: "复制路径" }).click();
    await expect(dialog.getByText("路径已复制", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { pathClipboard: string }).pathClipboard)).toBe(cachePath);
  } finally {
    preview.resolve();
  }
  await expect(dialog.locator("pre")).toHaveText(text);
  await expect(dialog.locator("script")).toHaveCount(0);
  const download = page.waitForEvent("download");
  await dialog.getByRole("link", { name: "下载" }).click();
  const saved = await download;
  expect(saved.suggestedFilename()).toBe(report.name);
  expect(readFileSync(await saved.path(), "utf8")).toBe(text);
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(reportButton).toBeFocused();

  await bubble.getByRole("button", { name: picture.name, exact: true }).click();
  const pictureDialog = page.getByRole("dialog", { name: picture.name, exact: true });
  await expect(pictureDialog.getByText("网页附件将在 1 小时内过期", { exact: true })).toBeVisible();
  const imagePreview = pictureDialog.getByRole("img", { name: picture.name });
  await expect(imagePreview).toBeVisible();
  await expect.poll(() => imagePreview.evaluate((element) => (element as HTMLImageElement).naturalWidth)).toBe(1);
  await pictureDialog.getByRole("button", { name: "关闭附件预览" }).click();
  await bubble.getByRole("button", { name: stale.name, exact: true }).click();
  const staleDialog = page.getByRole("dialog", { name: stale.name, exact: true });
  await expect(staleDialog.getByText("网页附件已过期", { exact: true })).toBeVisible();
  await expect(staleDialog.getByText("附件已过期", { exact: true })).toBeVisible();
  await expect(staleDialog.getByRole("link", { name: "下载" })).toHaveCount(0);
});

test("工作区和父文件的相对路径打开失败时显示完整目标路径", async ({ page }) => {
  const { workspaceFileRequests } = await mockControlCenter(page, { idleConversation: true });
  await mockPathClipboard(page);
  await page.route(new RegExp(`/api/conversations/${conversation.id}(?:\\?.*)?$`, "u"), (route) => route.fulfill({ json: {
    conversation: { ...conversation, latestRunStatus: "completed" },
    runs: [], messages: [{ id: "relative-file-link", conversationId: conversation.id, runId: null,
      role: "assistant", content: "[工作区缺失文件](missing.md)", revision: 1, complete: true,
      attachmentIds: [], createdAt: now, updatedAt: now }],
    messagePage: { hasMore: false, before: null }, attachments: [], approvals: [],
  } }));
  await page.goto("/");
  const workspacePopup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "工作区缺失文件" }).click();
  const workspaceFailure = await workspacePopup;
  await expect(workspaceFailure.getByRole("heading", { name: "文件不存在" })).toBeVisible();
  await expectCopiedPath(workspaceFailure, "/workspace/controller-center/missing.md");
  expect(workspaceFileRequests.at(-1)).toEqual({ path: "missing.md" });
  await workspaceFailure.close();

  await page.goto("/workspace-files/workspace-file-markdown");
  const nestedPopup = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开不存在文件" }).click();
  const nestedFailure = await nestedPopup;
  await expect(nestedFailure.getByRole("heading", { name: "文件不存在" })).toBeVisible();
  await expectCopiedPath(nestedFailure, "/home/ubuntu/documents/missing.md");
  expect(workspaceFileRequests.findLast((request) => request.path === "missing.md")).toEqual({
    path: "missing.md", baseFileId: "workspace-file-markdown",
  });
  await nestedFailure.close();
});

test("文件预览和失败页面完整展示长路径且复制保留特殊字符", async ({ page }, testInfo) => {
  await mockControlCenter(page);
  await mockPathClipboard(page);
  const directory = `/workspace/${"完整目录 名称100%#文件路径/".repeat(8)}`;
  const path = `${directory}interactive.html`;
  await page.route("**/api/workspace-files/workspace-file-script", (route) => route.fulfill({ json: { file: {
    id: "workspace-file-script", conversationId: conversation.id, name: "task.py", path: `${directory}task.py`,
    mediaType: "text/x-python; charset=utf-8", size: 64, expiresAt: now,
    contentUrl: "/api/workspace-files/workspace-file-script/content",
  } } }));
  await page.goto("/workspace-files/workspace-file-script");
  await expect(page.locator(".code-line-numbers")).toHaveText("1\n2\n3");
  await expectCopiedPath(page, `${directory}task.py`);
  const metadataPath = page.locator(".workspace-file-path code");
  expect(await metadataPath.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await metadataPath.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `/tmp/controller-center-file-path-meta-${testInfo.project.name}.png`, fullPage: true });
  await page.route("**/api/workspace-files/workspace-file-html", (route) => route.fulfill({ json: { file: {
    id: "workspace-file-html", conversationId: conversation.id, name: "interactive.html", path,
    mediaType: "text/html; charset=utf-8", size: 256, expiresAt: now,
    contentUrl: "/api/workspace-files/workspace-file-html/content",
  } } }));
  await page.route("**/api/workspace-files/workspace-file-html/content", (route) => route.fulfill({
    contentType: "text/html; charset=utf-8", body: '<h1>长路径页面</h1><a href="missing.md#L18">打开缺失文档</a>',
  }));
  await page.goto("/workspace-files/workspace-file-html");
  await expect(page.frameLocator(".workspace-file-html").getByRole("heading", { name: "长路径页面" })).toBeVisible();
  await expectCopiedPath(page, path);
  const code = page.locator(".workspace-file-path code");
  expect(await code.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await code.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  await expect(code).toHaveCSS("white-space", "pre-wrap");
  const popup = page.waitForEvent("popup");
  await page.frameLocator(".workspace-file-html").getByRole("link", { name: "打开缺失文档" }).click();
  const failure = await popup;
  await expect(failure.getByRole("heading", { name: "文件不存在" })).toBeVisible();
  await expectCopiedPath(failure, `${directory}missing.md`);
  const failurePath = failure.locator(".workspace-file-path code");
  expect(await failurePath.evaluate((element) => element.scrollWidth <= element.clientWidth + 1)).toBe(true);
  expect(await failurePath.evaluate((element) => element.scrollHeight <= element.clientHeight + 1)).toBe(true);
  expect(await failure.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: `/tmp/controller-center-file-path-html-${testInfo.project.name}.png`, fullPage: true });
  await failure.screenshot({ path: `/tmp/controller-center-file-path-error-${testInfo.project.name}.png`, fullPage: true });
  await failure.close();
});

test("路径复制复用浏览器降级方式并在复制失败时保留可选中的路径", async ({ page }, testInfo) => {
  test.skip(!["desktop", "compact-mobile"].includes(testInfo.project.name), "在桌面和窄屏检查剪贴板降级");
  await mockControlCenter(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => {
      throw new DOMException("denied", "NotAllowedError");
    } } });
    document.execCommand = () => {
      (window as unknown as { pathClipboard: string }).pathClipboard = document.querySelector("textarea")!.value;
      return true;
    };
  });
  await page.goto("/workspace-files/workspace-file-script");
  await expectCopiedPath(page, "/home/ubuntu/documents/task.py");
  await page.evaluate(() => { document.execCommand = () => false; });
  const copy = page.getByRole("button", { name: "复制完整路径" });
  await copy.click();
  await expect(copy).toHaveText("复制失败");
  await expect(copy).toHaveAttribute("title", "请选中路径手动复制");
  await expect(page.locator(".workspace-file-path code")).toHaveText("/home/ubuntu/documents/task.py");
  await expect(page.locator(".workspace-file-path code")).toHaveCSS("user-select", "text");
  await expect(page.locator("textarea")).toHaveCount(0);
  await page.evaluate(() => { document.execCommand = () => { throw new DOMException("denied", "NotAllowedError"); }; });
  await copy.click();
  await expect(copy).toHaveText("复制失败");
  await expect(page.locator("textarea")).toHaveCount(0);
});

test("Markdown 行号引用保持渲染视图并定位对应内容块", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "Markdown 行定位行为在桌面项目验证一次");
  await mockControlCenter(page);
  await page.goto("/workspace-files/workspace-file-markdown?line=7");

  await expect(page.locator(".workspace-file-content-document")).toBeVisible();
  await expect(page.locator(".workspace-file-content-source")).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Agent 报告" })).toBeVisible();
  const target = page.locator('[id$="workspace-markdown-source-target"]');
  await expect(target).toHaveCount(1);
  await expect(target).toContainText("本次处理");
  await expect(target).toHaveCSS("animation-name", "workspace-source-target-flash");
});

test("SVG 文件以图片上下文预览且不执行内嵌脚本", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "SVG 文件预览行为在桌面项目验证一次");
  await mockControlCenter(page);
  await page.goto("/workspace-files/workspace-file-svg");

  await expect(page.getByRole("heading", { name: "unsafe.svg" })).toBeVisible();
  const image = page.getByRole("img", { name: "unsafe.svg" });
  await expect(image).toBeVisible();
  await expect.poll(() => image.evaluate((element) => {
    const candidate = element as HTMLImageElement;
    return candidate.complete && candidate.naturalWidth === 240 && candidate.naturalHeight === 120;
  })).toBe(true);
  await expect.poll(() => page.evaluate(() => document.body.dataset.svgExecuted ?? null)).toBeNull();
});

test("移动端顶部栏可以打开历史抽屉、新建会话和本会话文件侧栏", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "mobile", "移动端顶部栏只在标准移动项目验证一次");
  await mockControlCenter(page);
  await page.goto("/");

  const topbar = page.locator(".mobile-chat-topbar");
  await expect(topbar).toBeVisible();
  await expect(topbar.getByRole("button", { name: "打开历史会话" })).toBeVisible();
  await expect(topbar.getByRole("button", { name: "新建会话" })).toBeVisible();
  await topbar.getByRole("button", { name: "打开历史会话" }).click();
  await expect(page.locator(".conversations-pane")).toBeVisible();
  await expect(page.locator(".conversations-pane").getByRole("button", { name: "新建会话" })).toBeVisible();
  await page.locator(".mobile-history-backdrop").click({ position: { x: 380, y: 120 } });

  const popupPromise = page.waitForEvent("popup");
  await page.getByRole("link", { name: "打开本地报告" }).click();
  const preview = await popupPromise;
  await expect(preview).toHaveURL(/\/workspace-files\/workspace-file-markdown(?:[?#]|$)/u);
  await preview.close();

  const filesButton = topbar.getByRole("button", { name: "打开本会话文件，1 个历史文件" });
  await expect(filesButton).toBeVisible();
  await filesButton.click();
  const filePanel = page.getByRole("complementary", { name: "本会话文件" });
  await expect(filePanel).toBeVisible();
  await expect(filePanel).toContainText("report.md");
  await filePanel.locator(".conversation-files-add-toggle").click();
  await expect(filePanel.getByLabel("Agent 文件路径")).toBeVisible();
  await page.screenshot({ path: "/tmp/controller-center-files-mobile.png", fullPage: true });
  await page.locator(".conversation-files-backdrop").click({ position: { x: 10, y: 120 } });
  await expect(filePanel).toBeHidden();
});

test("节点进入新会话时默认展开历史且恢复会话后保持原有状态", async ({ page }, testInfo) => {
  test.skip(!["desktop", "mobile"].includes(testInfo.project.name), "分别在桌面和标准移动布局验证一次");
  await mockControlCenter(page, { unopenedNode: true, historyCollapsed: true });
  await page.goto("/");

  const layout = page.locator(".layout");
  await expect(page.locator(".conversations-pane")).toBeVisible();
  if (testInfo.project.name === "desktop") {
    await expect(layout).not.toHaveClass(/history-collapsed/u);
  } else {
    await expect(layout).toHaveClass(/mobile-conversations/u);
  }

  await page.locator(".conversation-card").click();
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  if (testInfo.project.name === "desktop") {
    await page.getByRole("button", { name: "折叠历史会话" }).click();
    await expect(layout).toHaveClass(/history-collapsed/u);
  } else {
    await expect(layout).toHaveClass(/mobile-chat/u);
  }

  await page.reload();
  if (testInfo.project.name === "desktop") {
    await expect(layout).toHaveClass(/history-collapsed/u);
  } else {
    await expect(layout).toHaveClass(/mobile-chat/u);
  }
});

test("手动压缩显示会话状态，计入任务中心并在完成后恢复输入", async ({ page }, testInfo) => {
  const emitUpdate = await mockUiStream(page);
  const { compactRequests, completeCompaction } = await mockControlCenter(page, { idleConversation: true });
  let activeRuns = 0;
  await page.route("**/api/nodes", (route) => route.fulfill({ json: { data: [{ ...node, activeRuns }] } }));
  const deferred = Promise.withResolvers<void>();
  await page.route(`**/api/conversations/${conversation.id}/compact`, async (route) => {
    await deferred.promise;
    await route.fallback();
  });
  await page.goto("/");

  const compactButton = page.getByRole("button", { name: "压缩", exact: true });
  const nodeLoad = page.locator(".node-load");
  await expect(nodeLoad).toHaveText("0/3");
  await expect(compactButton).toBeEnabled();
  await compactButton.click();
  const dialog = page.getByRole("dialog", { name: "压缩当前会话？" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("聊天记录仍会保留");
  await expect(dialog).toContainText("会消耗一定 Token");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toBeHidden();

  await compactButton.click();
  await dialog.getByRole("button", { name: "确认压缩" }).click();
  const status = page.getByRole("status", { name: "当前压缩状态" });
  try {
    await expect(dialog).toBeHidden();
    await expect(status).toContainText("正在提交压缩");
    await expect(page.locator(".composer textarea")).toBeDisabled();
  } finally {
    deferred.resolve();
  }
  await expect.poll(() => compactRequests.length).toBe(1);
  expect(compactRequests[0]?.clientRequestId).toBeTruthy();
  await expect(status).toContainText("正在压缩上下文");
  await expect(nodeLoad).toHaveText("1/3");
  activeRuns = 1;
  await emitUpdate("node.updated", node.id);
  await expect(nodeLoad).toHaveText("2/3");
  await expect(page.getByRole("button", { name: "正在压缩" })).toBeDisabled();
  await expect(page.locator(".composer textarea")).toBeDisabled();
  await expect(page.locator(".composer textarea")).toHaveAttribute("placeholder", "正在压缩上下文…");

  const openTasks = testInfo.project.name === "desktop"
    ? page.locator(".node-footer").getByRole("button", { name: /任务中心/u })
    : page.locator(".mobile-toolbar").getByRole("button", { name: "消息中心" });
  await openTasks.click();
  const tasks = page.getByRole("main", { name: "全局任务中心" });
  const task = tasks.getByRole("button", { name: new RegExp(conversation.title, "u") });
  await tasks.getByRole("button", { name: "进行中", exact: true }).click();
  await expect(task).toContainText("正在压缩上下文");
  await expect(tasks.getByRole("region", { name: "任务概览" }).locator("strong").first()).toHaveText("1");
  await expect(tasks.getByRole("button", { name: "全部清除" })).toBeDisabled();
  await task.click();
  await expect(status).toContainText("正在压缩上下文");

  await openTasks.click();
  await tasks.getByRole("button", { name: "全部", exact: true }).click();
  await emitUpdate("conversation.compaction", completeCompaction());
  await expect(task).toContainText("上下文已压缩");
  await expect(tasks.getByRole("region", { name: "任务概览" }).locator("strong").first()).toHaveText("0");
  await expect(nodeLoad).toHaveText("1/3");
  activeRuns = 0;
  await emitUpdate("node.updated", node.id);
  await expect(nodeLoad).toHaveText("0/3");
  await task.click();
  await expect(page.locator(".composer textarea")).toBeEnabled();
});

test("压缩错误关闭后刷新和切换会话不重现，新一次失败仍可关闭", async ({ page }) => {
  const emitUpdate = await mockUiStream(page);
  const { compactRequests, compactionDismissRequests, failCompaction } = await mockControlCenter(page, { idleConversation: true });
  await page.goto("/");
  const errors = page.locator(".timeline .run-error");

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    await page.getByRole("button", { name: attempt === 1 ? "压缩" : "重试压缩", exact: true }).click();
    await page.getByRole("dialog", { name: "压缩当前会话？" }).getByRole("button", { name: "确认压缩" }).click();
    await expect(page.getByRole("button", { name: "正在压缩" })).toBeDisabled();
    failCompaction("压缩服务暂时不可用");
    await emitUpdate("conversation.compaction", `qa-compaction-${attempt}`);
    await expect(errors).toContainText("压缩失败：压缩服务暂时不可用");
    await errors.getByRole("button", { name: "关闭任务错误提示" }).click();
    await expect(errors).toHaveCount(0);
    expect(compactionDismissRequests[attempt - 1]).toEqual({ compactionId: `qa-compaction-${attempt}` });

    await page.reload();
    await expect(page.getByRole("button", { name: "重试压缩", exact: true })).toBeEnabled();
    await expect(errors).toHaveCount(0);
    if (attempt === 1) {
      await openNewChat(page);
      await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
      if (!await page.locator(".conversations-pane").isVisible()) {
        await page.locator(".mobile-chat-topbar").getByRole("button", { name: "打开历史会话" }).click();
      }
      await page.locator(".conversation-card").click();
      await expect(page.getByRole("button", { name: "重试压缩", exact: true })).toBeEnabled();
      await expect(errors).toHaveCount(0);
    }
  }
  expect(compactRequests).toHaveLength(2);
  expect(compactionDismissRequests).toHaveLength(2);
});

test("保存压缩错误关闭状态失败时保留原提示并允许重试", async ({ page }) => {
  const emitUpdate = await mockUiStream(page);
  const { failCompaction, compactionDismissRequests } = await mockControlCenter(page, { idleConversation: true });
  let rejected = false;
  await page.route(`**/api/conversations/${conversation.id}/compaction/error/dismiss`, async (route) => {
    if (!rejected) {
      rejected = true;
      await route.fulfill({ status: 503, json: { error: "保存关闭状态暂时失败" } });
    } else {
      await route.fallback();
    }
  });
  await page.goto("/");
  await page.getByRole("button", { name: "压缩", exact: true }).click();
  await page.getByRole("dialog", { name: "压缩当前会话？" }).getByRole("button", { name: "确认压缩" }).click();
  await expect(page.getByRole("button", { name: "正在压缩" })).toBeDisabled();
  failCompaction("压缩服务暂时不可用");
  await emitUpdate("conversation.compaction", "qa-compaction-1");
  const errors = page.locator(".timeline .run-error");
  const compactError = errors.filter({ hasText: "压缩失败：" });
  await compactError.getByRole("button", { name: "关闭任务错误提示" }).click();
  await expect(errors.filter({ hasText: "保存关闭状态暂时失败" })).toBeVisible();
  await expect(compactError).toBeVisible();
  expect(compactionDismissRequests).toHaveLength(0);
  await compactError.getByRole("button", { name: "关闭任务错误提示" }).click();
  await expect(errors).toHaveCount(0);
  expect(compactionDismissRequests).toEqual([{ compactionId: "qa-compaction-1" }]);
});

test("长对话可以滚动并正确渲染代码、公式和移动布局", async ({ page, context }, testInfo) => {
  const { presenceReports, quickSearchRequests } = await mockControlCenter(page);
  await page.route("**/api/nodes", (route) => route.fulfill({ json: {
    data: [{ ...node, capabilities: ["terminal_pty_v1", "terminal_sessions_v1"] }],
  } }));
  await page.goto("/");
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: new URL(page.url()).origin });

  const timeline = page.locator(".timeline");
  await expect(page.locator(".node-permission-badge")).toHaveText("全权限");
  await expect(page.locator(".composer .conversation-usage")).toContainText("总计457k");
  await expect(page.locator(".composer .conversation-usage")).toContainText("窗口400k");
  await expect(page.locator(".composer .conversation-usage")).toContainText("占用31%");
  await expect(page.getByRole("button", { name: "压缩", exact: true })).toBeDisabled();
  // Desktop names the open conversation above the timeline; phones use their own top bar.
  const chatHeader = page.locator(".chat-header");
  if (testInfo.project.name === "desktop") {
    await expect(chatHeader.locator(".chat-title")).toHaveText(conversation.title);
    await expect(chatHeader.locator(".chat-header-workspace")).toHaveText(/Controller Center/u);
    await expect(chatHeader.getByRole("button", { name: "终端" })).toBeVisible();
    const headerBox = await chatHeader.boundingBox();
    expect(headerBox?.height).toBeLessThanOrEqual(56);
  } else {
    await expect(chatHeader.locator(".chat-header-action:visible")).toHaveCount(0);
    await expect(page.locator(".mobile-chat-topbar > div > strong")).toHaveText(conversation.title);
  }
  await expect(page.locator(".markdown-content").last()).toBeVisible();
  await expect.poll(() => page.locator(".virtual-timeline-row").count()).toBeLessThan(30);
  await expect(page.locator(".katex")).toHaveCount(4);
  const formulaBox = await page.locator(".fbox").first().evaluate((element) => {
    const bounds = element.getBoundingClientRect();
    return { width: bounds.width, height: bounds.height };
  });
  expect(formulaBox.width).toBeGreaterThan(80);
  expect(formulaBox.height).toBeGreaterThan(20);
  await expect(page.locator(".code-block").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "中止本轮" })).toBeVisible();
  await expect(page.locator(".run-float .status-running .status-spinner")).toBeVisible();
  const currentWorkspace = page.getByRole("group", { name: /当前工作空间：Controller Center/ });
  await expect(currentWorkspace).toContainText("Controller Center");
  await expect(currentWorkspace).toContainText("/workspace/controller-center");
  await expect(page.locator(".composer-toolbar .model-setting > span, .composer-toolbar .effort-setting > span")).toHaveCount(0);
  await expect(page.getByRole("combobox", { name: "选择模型" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "选择思考强度" })).toBeVisible();
  const composerTypography = await page.locator(".composer textarea").evaluate((element) => {
    const style = getComputedStyle(element);
    return { family: style.fontFamily, size: style.fontSize, lineHeight: style.lineHeight };
  });
  const messageTypography = await page.locator(".markdown-content").first().evaluate((element) => {
    const style = getComputedStyle(element);
    return { family: style.fontFamily, size: style.fontSize, lineHeight: style.lineHeight };
  });
  const typography = {
    composerFamily: composerTypography.family,
    messageFamily: messageTypography.family,
    composerSize: composerTypography.size,
    messageSize: messageTypography.size,
    composerLineHeight: composerTypography.lineHeight,
    messageLineHeight: messageTypography.lineHeight,
  };
  expect(typography.composerFamily).toBe(typography.messageFamily);
  expect(typography.composerSize).toBe(typography.messageSize);
  expect(typography.composerLineHeight).toBe(typography.messageLineHeight);

  const dimensions = await timeline.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
  await timeline.evaluate((element) => {
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight - 160);
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeGreaterThanOrEqual(96);
  await expect(page.getByRole("button", { name: "滑动到底部" })).toBeVisible();
  await page.getByRole("button", { name: "滑动到底部" }).click();
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(2);
  await expect(page.getByRole("button", { name: "滑动到底部" })).toBeHidden();
  await expect(page.getByText("查看原始数据")).toHaveCount(0);

  const codeScroll = page.locator(".code-block-scroll").first();
  const codeDimensions = await codeScroll.evaluate((element) => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
  expect(codeDimensions.scrollWidth).toBeGreaterThan(codeDimensions.clientWidth);
  await page.locator(".code-block-toolbar button").first().click();
  await expect(page.locator(".code-block-toolbar button").first()).toHaveText("已复制");

  const pageWidth = await page.evaluate(() => ({ viewport: window.innerWidth, document: document.documentElement.scrollWidth }));
  expect(pageWidth.document).toBeLessThanOrEqual(pageWidth.viewport);

  const composerInput = page.locator(".composer textarea");
  await timeline.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(2);
  const initialInputHeight = await composerInput.evaluate((element) => element.getBoundingClientRect().height);
  await composerInput.fill("追加说明\n".repeat(8));
  await expect.poll(() => composerInput.evaluate((element) => element.getBoundingClientRect().height)).toBeGreaterThan(initialInputHeight);
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(2);
  await expect(page.getByRole("button", { name: "滑动到底部" })).toBeHidden();
  const composerBottom = await page.locator(".composer").evaluate((element) => element.getBoundingClientRect().bottom);
  expect(composerBottom).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight));
  if (testInfo.project.name !== "desktop") {
    const mobileToolbar = page.locator(".mobile-toolbar");
    await expect(mobileToolbar).toBeVisible();
    const toolbarPosition = await mobileToolbar.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      return { top: bounds.top, bottom: bounds.bottom, viewportHeight: window.innerHeight };
    });
    expect(toolbarPosition.top).toBeGreaterThan(toolbarPosition.viewportHeight / 2);
    expect(toolbarPosition.bottom).toBeLessThanOrEqual(toolbarPosition.viewportHeight);
    // The node tab holds the conversation; nodes slide in from the side over it.
    const nodeTab = mobileToolbar.getByRole("button", { name: /^节点与会话/u });
    await expect(nodeTab).toHaveAttribute("aria-current", "page");
    await expect(page.locator(".nodes-pane")).toBeHidden();
    await page.getByRole("button", { name: "打开节点列表" }).click();
    await expect(page.locator(".nodes-pane")).toBeVisible();
    await expect(page.locator(".chat-pane")).toBeVisible();
    await expect(page.locator(".nodes-pane .node-tool-buttons")).toBeVisible();
    const drawerWidth = await page.locator(".nodes-pane").evaluate((element) => element.getBoundingClientRect().width / window.innerWidth);
    expect(drawerWidth).toBeLessThan(0.95);
    await page.screenshot({ path: `/tmp/controller-center-node-drawer-${testInfo.project.name}.png`, fullPage: true });
    await page.getByRole("button", { name: "收起节点列表" }).click();
    await expect(page.locator(".nodes-pane")).toBeHidden();
    // Tapping the active tab toggles the drawer too.
    await nodeTab.click();
    await expect(page.locator(".nodes-pane")).toBeVisible();
    await page.locator(".node-card").filter({ hasText: node.name }).click();
    await expect(page.locator(".nodes-pane")).toBeHidden();
    await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
    await expect(page.getByRole("button", { name: "打开历史会话" })).toBeVisible();
    const actionBounds = await page.locator(".send-button, .run-float .stop-button").evaluateAll((elements) => elements.map((element) => {
      const bounds = element.getBoundingClientRect();
      return { left: bounds.left, right: bounds.right, viewport: window.innerWidth };
    }));
    expect(actionBounds.every(({ left, right, viewport }) => left >= 0 && right <= viewport)).toBe(true);
    if (testInfo.project.name === "compact-mobile") {
      const toolbar = page.locator(".composer-toolbar");
      const toolbarOverflow = await toolbar.evaluate((element) => ({ clientWidth: element.clientWidth, scrollWidth: element.scrollWidth }));
      expect(toolbarOverflow.scrollWidth).toBeGreaterThan(toolbarOverflow.clientWidth);
      await toolbar.evaluate((element) => { element.scrollLeft = element.scrollWidth; });
      const effortVisible = await page.getByRole("combobox", { name: "选择思考强度" }).evaluate((element) => {
        const bounds = element.getBoundingClientRect();
        const toolbarBounds = element.closest(".composer-toolbar")!.getBoundingClientRect();
        return bounds.left >= toolbarBounds.left && bounds.right <= toolbarBounds.right;
      });
      expect(effortVisible).toBe(true);
    }
  }
  await composerInput.fill("");

  await timeline.evaluate((element) => {
    element.scrollTop = Math.max(0, element.scrollHeight - element.clientHeight - 160);
    element.dispatchEvent(new Event("scroll", { bubbles: true }));
  });
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeGreaterThanOrEqual(96);
  await expect(page.getByRole("button", { name: "滑动到底部" })).toBeVisible();
  const readingScrollTop = await timeline.evaluate((element) => element.scrollTop);
  await composerInput.fill("阅读历史消息时继续编辑\n".repeat(8));
  await expect(page.getByRole("button", { name: "滑动到底部" })).toBeVisible();
  await expect.poll(async () => Math.abs(await timeline.evaluate((element) => element.scrollTop) - readingScrollTop)).toBeLessThanOrEqual(2);
  await composerInput.fill("");

  await page.screenshot({ path: `/tmp/controller-center-${testInfo.project.name}.png`, fullPage: true });

  const globalNavigation = testInfo.project.name === "desktop" ? page.locator(".node-footer") : page.locator(".mobile-toolbar");
  await globalNavigation.getByRole("button", { name: /快速切换/ }).click();
  const switcher = page.getByRole("dialog", { name: "快速切换" });
  await expect(switcher).toBeVisible();
  await expect(switcher.getByText("输入节点名称或会话名称开始搜索")).toBeVisible();
  await page.waitForTimeout(250);
  expect(quickSearchRequests).toEqual([]);
  await page.screenshot({ path: `/tmp/controller-center-switcher-${testInfo.project.name}.png`, fullPage: true });
  await switcher.getByRole("textbox", { name: "搜索节点或历史会话" }).fill("检查长内容");
  await expect.poll(() => quickSearchRequests.length).toBe(1);
  expect(new URLSearchParams(quickSearchRequests[0]).get("includeTotal")).toBe("false");
  await switcher.getByRole("button", { name: new RegExp(conversation.title) }).click();
  await expect(switcher).toBeHidden();
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  await globalNavigation.getByRole("button", { name: "设置" }).click();
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
  if (testInfo.project.name !== "desktop") {
    const mobileToolbar = page.locator(".mobile-toolbar");
    await expect(mobileToolbar).toBeVisible();
    await expect(mobileToolbar.locator("button").nth(0)).toContainText("节点1/1");
    await expect(mobileToolbar.locator("button").nth(1)).toContainText("消息");
    await expect(mobileToolbar.locator("button").nth(2)).toContainText("知识库");
    await expect(mobileToolbar.locator("button").nth(3)).toContainText("搜索");
    await expect(mobileToolbar.locator("button").nth(4)).toContainText("设置");
    await expect(mobileToolbar.locator(".node-count")).toHaveCount(0);
  }
  await expect(page.locator(".settings-version")).toContainText(`v${webVersion}`);
  await page.locator(".settings-layout nav").getByRole("button", { name: "工作空间" }).click();
  await expect(page.getByRole("region", { name: "工作空间管理" })).toBeVisible();
  await expect(page.locator(".workspace-card")).toContainText("Controller Center");
  await expect(page.locator(".workspace-card")).toContainText("/workspace/controller-center");
  await expect(page.locator(".workspace-card").getByRole("button", { name: "编辑" })).toHaveCount(0);
  await page.getByRole("button", { name: "添加工作空间" }).click();
  await expect(page.getByPlaceholder("例如 /root/codes/project-a")).toBeVisible();
  await page.locator(".workspace-add-form").getByRole("button", { name: "取消" }).click();
  await page.getByRole("button", { name: "关闭设置" }).click();
  if (testInfo.project.name === "desktop") {
    await page.locator(".node-card").filter({ hasText: node.name }).click();
    await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  }
  await globalNavigation.getByRole("button", { name: /消息中心|任务中心|全局任务中心/ }).click();
  await expect(page.getByRole("main", { name: "全局任务中心" })).toBeVisible();
  await expect(page.getByText("这是最新回复的摘要，点击后可以直接返回对应会话。")).toBeVisible();
  await expect(page.getByText("未读优先，最多 200 个会话", { exact: false })).toBeVisible();
  await page.getByRole("textbox", { name: "搜索全局任务" }).fill("没有这个任务");
  await expect(page.getByText("这里暂时没有任务")).toBeVisible();
  await page.getByRole("textbox", { name: "搜索全局任务" }).fill("");
  await page.getByRole("combobox", { name: "按节点筛选" }).selectOption(node.id);
  await page.getByRole("button", { name: "全部标为已读" }).click();
  if (testInfo.project.name === "desktop") {
    await expect(page.locator(".nodes-pane")).toBeVisible();
    await expect(page.locator(".conversations-pane")).toBeHidden();
    const taskLayout = await page.locator(".layout").evaluate((layout) => {
      const nodes = layout.querySelector(".nodes-pane")!.getBoundingClientRect();
      const tasks = layout.querySelector(".task-center-page")!.getBoundingClientRect();
      return { nodesRight: nodes.right, tasksLeft: tasks.left };
    });
    expect(Math.abs(taskLayout.nodesRight - taskLayout.tasksLeft)).toBeLessThanOrEqual(1);
  }
  await expect.poll(() => presenceReports.some((report) => report.conversationId === null && report.visible === true)).toBe(true);
  await page.screenshot({ path: `/tmp/controller-center-tasks-${testInfo.project.name}.png`, fullPage: true });
  if (testInfo.project.name === "desktop") {
    await page.locator(".node-card").filter({ hasText: node.name }).click();
    await expect(page.getByRole("main", { name: "全局任务中心" })).toBeHidden();
    await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  } else {
    await page.getByRole("button", { name: "返回工作台" }).click();
  }
  await globalNavigation.getByRole("button", { name: /消息中心|任务中心|全局任务中心/ }).click();
  await page.locator(".task-center-item").filter({ hasText: conversation.title }).click();
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  if (testInfo.project.name !== "desktop") {
    // A task opens in the node tab, which keeps the conversation apart from the message tab.
    await expect(page.locator(".mobile-toolbar").getByRole("button", { name: /^节点与会话/u })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("main", { name: "全局任务中心" })).toBeHidden();
  }
  await expect.poll(() => presenceReports.some((report) => report.conversationId === conversation.id && report.visible === true)).toBe(true);

  if (testInfo.project.name === "desktop") {
    const toggleAlignment = await page.locator(".layout").evaluate((layout) => {
      const nodes = layout.querySelector(".nodes-pane")!.getBoundingClientRect();
      const conversations = layout.querySelector(".conversations-pane")!.getBoundingClientRect();
      const nodeToggle = layout.querySelector(".node-toggle")!.getBoundingClientRect();
      const historyToggle = layout.querySelector(".history-toggle")!.getBoundingClientRect();
      return {
        nodeOffset: Math.abs(nodeToggle.top + nodeToggle.height / 2 - (nodes.top + nodes.height / 2)),
        historyOffset: Math.abs(historyToggle.top + historyToggle.height / 2 - (conversations.top + conversations.height / 2)),
      };
    });
    expect(toggleAlignment.nodeOffset).toBeLessThanOrEqual(1);
    expect(toggleAlignment.historyOffset).toBeLessThanOrEqual(1);
    await page.getByRole("button", { name: "修改 移动工作站 的名称" }).click();
    await expect(page.locator(".node-rename")).toBeVisible();
    expect(Number.parseFloat(await page.locator(".node-rename-field input").evaluate((element) => getComputedStyle(element).fontSize))).toBeLessThanOrEqual(11);
    await page.screenshot({ path: "/tmp/controller-center-desktop-rename.png", fullPage: true });
    await page.getByRole("button", { name: "关闭重命名" }).click();
    await page.getByRole("button", { name: "折叠节点栏" }).click();
    await page.getByRole("button", { name: "折叠历史会话" }).click();
    await expect.poll(async () => (await page.locator(".nodes-pane").boundingBox())?.width ?? Infinity).toBeLessThanOrEqual(72);
    await expect.poll(async () => (await page.locator(".conversations-pane").boundingBox())?.width ?? Infinity).toBeLessThanOrEqual(60);
    await expect(page.locator(".node-identity")).toContainText("移");
    await expect(page.getByRole("button", { name: "新建会话" })).toBeVisible();
    await page.screenshot({ path: "/tmp/controller-center-desktop-collapsed.png", fullPage: true });
  }
});

test("历史消息使用有界阅读模式并可返回最新消息", async ({ page }) => {
  await mockControlCenter(page, { idleConversation: true, paginatedHistory: true });
  await page.goto("/");

  const timeline = page.locator(".timeline");
  await expect(page.locator(".markdown-content").last()).toBeVisible();
  await timeline.evaluate((element) => { element.scrollTop = 0; });
  const loadEarlier = page.getByRole("button", { name: "加载更早消息" });
  await expect(loadEarlier).toBeVisible();
  await loadEarlier.click();

  const returnLatest = page.getByRole("button", { name: "历史阅读模式 · 返回最新消息" });
  await expect(returnLatest).toBeVisible();
  await expect(returnLatest).toHaveAttribute("title", /最多保留 500 条/);
  await returnLatest.click();

  await expect(returnLatest).toBeHidden();
  await expect.poll(() => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight)).toBeLessThanOrEqual(2);
});

test("上下定位用户对话会跨历史分页并短暂标记，最早一条可选择跳到顶部", async ({ page }, testInfo) => {
  await mockControlCenter(page, { idleConversation: true });
  const userPositions = new Set([25, 100, 104, 110, 116, 150]);
  const messages = longConversationHistory.map((message, index) => ({
    ...message,
    role: userPositions.has(index) ? "user" : "assistant",
    content: userPositions.has(index) ? `用户对话 ${index + 1}：记录已整理。` : `助手记录 ${index + 1}`,
  }));
  const detail = (start: number, end = start + 60) => ({
    conversation,
    runs: [],
    approvals: [],
    attachments: [],
    messages: messages.slice(start, end),
    messagePage: { hasMore: start > 0, before: start > 0 ? messages[start].id : null },
  });
  const lookups: Array<{ direction: string | null; anchor: string | null }> = [];
  await page.route(`**/api/conversations/${conversation.id}?*`, (route) => route.fulfill({ json: detail(100) }));
  await page.route(`**/api/conversations/${conversation.id}/user-dialogue?*`, (route) => {
    const params = new URL(route.request().url()).searchParams;
    const direction = params.get("direction");
    const anchor = params.get("anchorMessage");
    lookups.push({ direction, anchor });
    if (direction === "top") return route.fulfill({ json: { target: { messageId: null, detail: detail(0) } } });
    const anchorIndex = messages.findIndex((item) => item.id === anchor);
    const targetIndex = direction === "previous"
      ? messages.findLastIndex((item, index) => item.role === "user" && index < anchorIndex)
      : messages.findIndex((item, index) => item.role === "user" && index > anchorIndex);
    const target = targetIndex < 0 ? null : { messageId: messages[targetIndex].id, detail: detail(Math.max(0, targetIndex - 12)) };
    return route.fulfill({ json: { target } });
  });
  await page.goto("/");

  const timeline = page.locator(".timeline");
  const previous = page.getByRole("button", { name: "上一条用户对话", exact: true });
  const next = page.getByRole("button", { name: "下一条用户对话", exact: true });
  const rail = page.getByRole("group", { name: "用户对话定位" });
  const highlighted = timeline.locator(".user-dialogue-highlight .timeline-user");
  const top = page.getByRole("button", { name: "跳到顶部", exact: true });
  await expect(rail.getByRole("button")).toHaveCount(2);
  await expect(previous).toHaveText("↑");
  await expect(next).toHaveText("↓");
  const [previousBox, nextBox, railBox] = await Promise.all([
    previous.boundingBox(), next.boundingBox(), rail.boundingBox(),
  ]);
  expect(railBox!.width).toBe(30);
  if (testInfo.project.name === "desktop") {
    expect(previousBox!.height).toBeLessThanOrEqual(36);
    const viewportBox = (await timeline.boundingBox())!;
    expect(railBox!.y).toBeGreaterThan(viewportBox.y + viewportBox.height / 2);
  } else {
    expect(previousBox!.height).toBeGreaterThanOrEqual(44);
  }
  expect(previousBox!.x).toBe(nextBox!.x);
  expect(previousBox!.width).toBe(nextBox!.width);
  expect(nextBox!.y).toBeGreaterThanOrEqual(previousBox!.y + previousBox!.height);
  const scrollTop = () => timeline.evaluate((element) => element.scrollTop);
  const distanceToBottom = () => timeline.evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight);
  const press = (button: Locator) => testInfo.project.use.hasTouch ? button.tap() : button.click();
  await expect.poll(distanceToBottom).toBeLessThanOrEqual(2);
  const latestTop = await scrollTop();

  await timeline.press("ArrowUp");
  await expect.poll(distanceToBottom).toBeGreaterThan(30);
  await timeline.press("ArrowDown");
  await expect.poll(distanceToBottom).toBeLessThanOrEqual(2);

  const composer = page.locator(".composer textarea");
  await composer.press("PageUp");
  await expect.poll(scrollTop).toBeLessThan(latestTop - 100);
  await composer.press("PageDown");
  await expect.poll(distanceToBottom).toBeLessThanOrEqual(2);

  const touch = testInfo.project.use.hasTouch ? await page.context().newCDPSession(page) : null;
  async function holdArrow(button: Locator, sign: -1 | 1): Promise<void> {
    const box = (await button.boundingBox())!;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const start = await scrollTop();
    if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    else { await page.mouse.move(point.x, point.y); await page.mouse.down(); }
    const release = await timeline.evaluateHandle((element) => ({
      observation: new Promise<number>((resolve) => {
        document.addEventListener("pointerup", () => {
          const scrollBy = element.scrollBy;
          let commands = 0;
          element.scrollBy = (...args) => { commands++; Reflect.apply(scrollBy, element, args); };
          window.setTimeout(() => {
            element.scrollBy = scrollBy;
            resolve(commands);
          }, 400);
        }, { once: true });
      }),
    }));
    try {
      await expect.poll(async () => sign * ((await scrollTop()) - start)).toBeGreaterThan(120);
      const during = await scrollTop();
      await expect.poll(async () => sign * ((await scrollTop()) - during)).toBeGreaterThan(50);
    } finally {
      if (touch) await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      else await page.mouse.up();
    }
    // Virtual rows can adjust the offset as they finish measuring. The button must stop issuing scrolls on release.
    const commands = await release.evaluate((value) => value.observation);
    await release.dispose();
    expect(commands).toBe(0);
    await expect(highlighted).toHaveCount(0);
  }

  await holdArrow(previous, -1);
  await timeline.evaluate((element) => { element.scrollTop = (element.scrollHeight - element.clientHeight) / 2; });
  await expect.poll(distanceToBottom).toBeGreaterThan(1000);
  await holdArrow(next, 1);
  await timeline.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect.poll(distanceToBottom).toBeLessThanOrEqual(2);
  await expect(highlighted).toHaveCount(0);
  expect(lookups).toHaveLength(0);

  await timeline.press("ArrowLeft");
  await expect(highlighted).toHaveText("用户对话 151：记录已整理。");
  await press(previous);
  await expect(highlighted).toHaveText("用户对话 117：记录已整理。");
  await expect(highlighted).toBeInViewport();
  const [messageBox, timelineBox] = await Promise.all([highlighted.boundingBox(), timeline.boundingBox()]);
  expect(messageBox!.y - timelineBox!.y).toBeGreaterThan(24);
  expect(messageBox!.y - timelineBox!.y).toBeLessThan(timelineBox!.height / 2);
  await timeline.press("ArrowRight");
  await expect(highlighted).toHaveText("用户对话 151：记录已整理。");

  await timeline.evaluate((element) => {
    element.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    element.scrollTop = 0;
  });
  await expect(timeline.getByText("用户对话 101：记录已整理。", { exact: true })).toBeInViewport();
  await press(previous);
  await expect(highlighted).toHaveText("用户对话 26：记录已整理。");
  expect(lookups).toContainEqual({ direction: "previous", anchor: "history-message-100" });
  await press(next);
  await expect(highlighted).toHaveText("用户对话 101：记录已整理。");
  expect(lookups).toContainEqual({ direction: "next", anchor: "history-message-25" });
  await press(previous);
  await expect(highlighted).toHaveText("用户对话 26：记录已整理。");
  await press(previous);
  await expect(top).toBeVisible();
  await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeGreaterThan(100);
  await expect(highlighted).toHaveCount(0);
  await expect(top).toBeHidden({ timeout: 8_000 });

  await press(previous);
  await top.click();
  await expect(timeline.getByText("助手记录 1", { exact: true })).toBeInViewport();
  await expect.poll(() => timeline.evaluate((element) => element.scrollTop)).toBeLessThanOrEqual(2);
  expect(lookups).toContainEqual({ direction: "top", anchor: null });
});

test("后台运行会话的延迟刷新不会抢回当前会话", async ({ page }, testInfo) => {
  const backgroundConversation = {
    ...conversation,
    id: "background-conversation",
    title: "后台正在运行的会话",
  };
  const selectedConversation = {
    ...conversation,
    id: "selected-conversation",
    title: "我正在查看的会话",
    latestRunStatus: "completed",
  };

  await page.addInitScript(({ nodeId, conversationId }) => {
    if (!sessionStorage.getItem("controller-center:selected-node")) {
      sessionStorage.setItem("controller-center:selected-node", nodeId);
      sessionStorage.setItem("controller-center:selected-conversation", conversationId);
    }
  }, { nodeId: node.id, conversationId: backgroundConversation.id });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: "id: 1\nevent: update\ndata: {\"revision\":1}\n\nid: 2\nevent: update\ndata: {\"revision\":2}\n\n",
      });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node] } });
    } else if (url.pathname === "/api/conversations" && url.searchParams.has("nodeId")) {
      await route.fulfill({ json: { data: [backgroundConversation, selectedConversation] } });
    } else if (url.pathname === `/api/conversations/${backgroundConversation.id}`) {
      await new Promise((resolve) => setTimeout(resolve, 450));
      await route.fulfill({
        json: { conversation: backgroundConversation, runs: [run], messages: [], attachments: [], approvals: [] },
      });
    } else if (url.pathname === `/api/conversations/${selectedConversation.id}`) {
      await route.fulfill({
        json: {
          conversation: selectedConversation,
          runs: [],
          attachments: [],
          approvals: [],
          messages: [{
            id: "selected-message",
            conversationId: selectedConversation.id,
            runId: null,
            role: "assistant",
            content: "这是当前会话的内容",
            revision: 1,
            complete: true,
            attachmentIds: [],
            createdAt: now,
            updatedAt: now,
          }],
        },
      });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  if (testInfo.project.name !== "desktop") {
    await page.getByRole("button", { name: "打开历史会话" }).click();
  }
  await page.locator(".conversation-card").filter({ hasText: selectedConversation.title }).click();
  await expect(page.locator(".chat-title strong")).toHaveText(selectedConversation.title);
  await expect(page.getByText("这是当前会话的内容")).toBeVisible();

  for (let index = 0; index < 3; index += 1) {
    if (testInfo.project.name !== "desktop") await page.getByRole("button", { name: "打开历史会话" }).click();
    await page.locator(".conversation-card").filter({ hasText: backgroundConversation.title }).click();
    await expect(page.locator(".chat-title strong")).toHaveText(backgroundConversation.title);
    if (testInfo.project.name !== "desktop") await page.getByRole("button", { name: "打开历史会话" }).click();
    await page.locator(".conversation-card").filter({ hasText: selectedConversation.title }).click();
    await expect(page.locator(".chat-title strong")).toHaveText(selectedConversation.title);
  }

  await page.waitForTimeout(800);
  await expect(page.locator(".chat-title strong")).toHaveText(selectedConversation.title);
  await expect(page.locator(".conversation-card").filter({ hasText: backgroundConversation.title })).not.toHaveClass(/selected/);
});

test("在不同节点之间切换时恢复各自最后打开的会话", async ({ page }, testInfo) => {
  let adjacentDetailDelay: Promise<void> | undefined;
  const secondNode = {
    ...node,
    id: "build-node",
    name: "构建节点",
    reportedName: "build-node",
    workspaces: node.workspaces.map((workspace) => ({
      ...workspace,
      id: "build-workspace",
      nodeId: "build-node",
      name: "构建工作区",
      path: "/workspace/build",
    })),
  };
  const firstConversation = {
    ...conversation,
    id: "node-a-conversation",
    title: "节点 A 上次打开的会话",
    latestRunStatus: "completed",
  };
  const adjacentConversation = {
    ...firstConversation,
    id: "node-a-adjacent-conversation",
    title: "节点 A 的另一个会话",
  };
  const secondConversation = {
    ...conversation,
    id: "node-b-conversation",
    nodeId: secondNode.id,
    workspaceId: secondNode.workspaces[0]!.id,
    title: "节点 B 上次打开的会话",
    latestRunStatus: "completed",
  };
  const detailFor = (selected: typeof firstConversation) => ({
    conversation: selected,
    runs: [],
    approvals: [],
    attachments: [],
    messagePage: { hasMore: false, before: null },
    messages: [{
      id: `${selected.id}-message`,
      conversationId: selected.id,
      runId: null,
      role: "assistant",
      content: `${selected.title}的内容`,
      revision: 1,
      complete: true,
      attachmentIds: [],
      createdAt: now,
      updatedAt: now,
    }],
  });

  await page.addInitScript(({ nodeId, conversationId }) => {
    if (!sessionStorage.getItem("controller-center:selected-node")) {
      sessionStorage.setItem("controller-center:selected-node", nodeId);
      sessionStorage.setItem("controller-center:selected-conversation", conversationId);
    }
  }, { nodeId: node.id, conversationId: firstConversation.id });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node, secondNode] } });
    } else if (url.pathname === "/api/conversations") {
      const nodeId = url.searchParams.get("nodeId");
      const data = nodeId === node.id ? [firstConversation, adjacentConversation] : nodeId === secondNode.id ? [secondConversation] : [];
      await route.fulfill({ json: { data, total: data.length, nextCursor: null } });
    } else if (url.pathname === `/api/conversations/${firstConversation.id}`) {
      await route.fulfill({ json: detailFor(firstConversation) });
    } else if (url.pathname === `/api/conversations/${adjacentConversation.id}`) {
      await adjacentDetailDelay;
      await route.fulfill({ json: detailFor(adjacentConversation) });
    } else if (url.pathname === `/api/conversations/${secondConversation.id}`) {
      await route.fulfill({ json: detailFor(secondConversation) });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  async function switchNode(name: string): Promise<void> {
    const trigger = testInfo.project.name === "desktop"
      ? page.locator(".node-footer").getByRole("button", { name: /快速切换/ })
      : page.locator(".mobile-toolbar").getByRole("button", { name: "快速切换" });
    await trigger.click();
    const switcher = page.getByRole("dialog", { name: "快速切换" });
    await switcher.getByRole("textbox", { name: "搜索节点或历史会话" }).fill(name);
    await switcher.locator("button").filter({ hasText: name }).click();
  }

  await page.goto("/");
  await expect(page.locator(".chat-title strong")).toHaveText(firstConversation.title);
  const composer = page.locator(".composer textarea");

  if (testInfo.project.name === "desktop") {
    const modifier = (await page.evaluate(() => navigator.platform.includes("Mac"))) ? "Meta" : "Control";
    const shortcut = (arrow: string) => page.keyboard.press(`${modifier}+Shift+Arrow${arrow}`);
    const search = page.getByRole("textbox", { name: "搜索会话" });
    await composer.fill("节点 A 的草稿");
    await composer.press("ArrowLeft");
    await expect(composer).toHaveJSProperty("selectionStart", "节点 A 的草稿".length - 1);
    await composer.selectText();
    await shortcut("Down");
    await expect(page.locator(".chat-title strong")).toHaveText(adjacentConversation.title);
    await expect(composer).toBeFocused();
    await composer.dispatchEvent("compositionstart");
    await shortcut("Up");
    await expect(page.locator(".conversation-card.selected")).toContainText(adjacentConversation.title);
    await composer.dispatchEvent("compositionend");
    await search.focus();
    await shortcut("Up");
    await expect(page.locator(".conversation-card.selected")).toContainText(adjacentConversation.title);
    await composer.focus();
    await shortcut("Up");
    await expect(page.locator(".chat-title strong")).toHaveText(firstConversation.title);
    await expect(composer).toHaveValue("节点 A 的草稿");
    await expect(composer).toBeFocused();
    await shortcut("Right");
    await expect(page.locator(".node-card.selected")).toContainText(secondNode.name);
    await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
    await expect(composer).toBeFocused();
    await expect(page.getByRole("dialog", { name: "快速切换" })).toHaveCount(0);
    await shortcut("Left");
    await expect(page.locator(".chat-title strong")).toHaveText(firstConversation.title);
    await expect(composer).toBeFocused();

    await expect(page.locator(".conversation-card").filter({ hasText: adjacentConversation.title })).toBeVisible();
    const delayedDetail = Promise.withResolvers<void>();
    adjacentDetailDelay = delayedDetail.promise;
    await shortcut("Down");
    await expect(page.getByRole("heading", { name: "正在恢复会话" })).toBeVisible();
    await search.focus();
    delayedDetail.resolve();
    await expect(page.locator(".chat-title strong")).toHaveText(adjacentConversation.title);
    await expect(search).toBeFocused();
    await composer.focus();
    await shortcut("Up");
    await expect(page.locator(".chat-title strong")).toHaveText(firstConversation.title);
    await expect(composer).toBeFocused();
  }

  await switchNode(secondNode.name);
  await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
  if (testInfo.project.name === "desktop") await expect(composer).toBeFocused();
  else await expect(composer).not.toBeFocused();
  const secondConversationCard = page.locator(".conversation-card").filter({ hasText: secondConversation.title });
  await expect(secondConversationCard).toBeVisible();
  await secondConversationCard.click();
  await expect(page.locator(".chat-title strong")).toHaveText(secondConversation.title);
  await expect(composer).toBeFocused();

  await switchNode(node.name);
  await expect(page.locator(".chat-title strong")).toHaveText(firstConversation.title);
  await expect(composer).toBeFocused();
  await switchNode(secondNode.name);
  await expect(page.locator(".chat-title strong")).toHaveText(secondConversation.title);

  expect(await page.evaluate((nodeId) => sessionStorage.getItem(`controller-center:selected-conversation-by-node:${encodeURIComponent(nodeId)}`), node.id)).toBe(firstConversation.id);
  expect(await page.evaluate((nodeId) => sessionStorage.getItem(`controller-center:selected-conversation-by-node:${encodeURIComponent(nodeId)}`), secondNode.id)).toBe(secondConversation.id);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("controller-center:selected-node"))).toBe(secondNode.id);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("controller-center:selected-conversation"))).toBe(secondConversation.id);
  await page.reload();
  await expect(page.locator(".chat-title strong")).toHaveText(secondConversation.title);
});

test("本地缓存的会话已被删除时自动回到当前节点的新会话", async ({ page }) => {
  const missingConversationId = "deleted-conversation";
  await page.addInitScript(({ nodeId, conversationId }) => {
    sessionStorage.setItem("controller-center:selected-node", nodeId);
    sessionStorage.setItem("controller-center:selected-conversation", conversationId);
  }, { nodeId: node.id, conversationId: missingConversationId });

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node] } });
    } else if (url.pathname === "/api/conversations" && url.searchParams.has("nodeId")) {
      await route.fulfill({ json: { data: [conversation], total: 1, nextCursor: null } });
    } else if (url.pathname === `/api/conversations/${missingConversationId}`) {
      await route.fulfill({ status: 404, json: { error: "Conversation not found" } });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
  await expect(page.locator(".connection-banner")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem("controller-center:selected-conversation"))).toBeNull();
  await expect.poll(() => page.evaluate((nodeId) => sessionStorage.getItem(`controller-center:selected-conversation-by-node:${encodeURIComponent(nodeId)}`), node.id)).toBeNull();
  await expect(page.locator(".node-card").filter({ hasText: node.name })).toHaveClass(/selected/);
});

test("后台刷新显示真实错误上下文，支持关闭并在重试成功后清除", async ({ page }) => {
  let conversationRequests = 0;
  await page.addInitScript((nodeId) => {
    sessionStorage.setItem("controller-center:selected-node", nodeId);
    sessionStorage.removeItem("controller-center:selected-conversation");
  }, node.id);

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node] } });
    } else if (url.pathname === "/api/conversations" && url.searchParams.has("nodeId")) {
      conversationRequests += 1;
      if (conversationRequests === 1 || conversationRequests === 3) {
        await route.fulfill({
          status: 503,
          headers: { "X-Request-Id": "conversation-refresh-503" },
          json: { error: "会话数据库暂时不可用" },
        });
      } else {
        await route.fulfill({ json: { data: [conversation], total: 1, nextCursor: null } });
      }
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  const banner = page.locator(".connection-banner");
  await expect(banner).toContainText("刷新会话列表失败：会话数据库暂时不可用");
  await expect(banner).toContainText("HTTP 503");
  await expect(banner).toContainText("请求 ID conversation-refresh-503");
  await expect(banner).not.toContainText("无法连接控制中心：");

  await banner.getByRole("button", { name: "关闭错误提示" }).click();
  await expect(banner).toHaveCount(0);

  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect.poll(() => conversationRequests).toBeGreaterThanOrEqual(2);
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(banner).toContainText("刷新会话列表失败：会话数据库暂时不可用");
  await banner.getByRole("button", { name: "立即重试" }).click();
  await expect(banner).toHaveCount(0);
  await expect.poll(() => conversationRequests).toBeGreaterThanOrEqual(4);
});

async function openNewChat(page: Page): Promise<void> {
  const historyButton = page.locator(".conversations-pane").getByRole("button", { name: "新建会话" });
  if (await historyButton.isVisible()) await historyButton.click();
  else await page.locator(".mobile-chat-topbar").getByRole("button", { name: "新建会话" }).click();
}

test("Fast 模式保存选择并明确下发开启和关闭，切换不支持的模型会关闭", async ({ page }) => {
  await mockControlCenter(page, { idleConversation: true, fastSupported: true });
  const submissions: Array<{ fastMode?: boolean; model?: string }> = [];
  await page.route(`**/api/conversations/${conversation.id}/runs`, async (route) => {
    submissions.push(route.request().postDataJSON());
    await route.fulfill({ json: { run: { ...run, status: "completed", finishedAt: now } } });
  });
  await page.goto("/");
  const fast = page.getByRole("button", { name: "Fast 模式", exact: true });
  await expect(fast).toBeEnabled();
  await fast.click();
  await expect(fast).toHaveAttribute("aria-pressed", "true");
  await expect(fast).not.toHaveAttribute("title");
  await expect(page.locator(".fast-mode-note")).toHaveCount(0);
  await page.reload();
  await expect(fast).toHaveAttribute("aria-pressed", "true");
  const composer = page.locator(".composer textarea");
  await composer.fill("使用 Fast 发送");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => submissions.map((input) => input.fastMode)).toEqual([true]);
  await expect(composer).toHaveValue("");
  await fast.click();
  await composer.fill("关闭 Fast 发送");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => submissions.map((input) => input.fastMode)).toEqual([true, false]);
  await expect(composer).toHaveValue("");
  await fast.click();
  await page.getByRole("combobox", { name: "选择模型" }).selectOption("standard-only");
  await expect(fast).toHaveAttribute("aria-pressed", "false");
  await expect(fast).toBeDisabled();
  await page.getByRole("combobox", { name: "选择模型" }).selectOption("");
  await expect(fast).toBeEnabled();
  await fast.click();
  await composer.fill("使用本机默认模型的 Fast");
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect.poll(() => submissions[2]).toMatchObject({ fastMode: true, model: "gpt-6-astra" });
});

test("旧节点禁用 Fast 且历史回复不显示虚构的速度", async ({ page }) => {
  await mockControlCenter(page, { idleConversation: true });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Fast 模式", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Token 输出速度", { exact: true })).toHaveCount(0);
});

test("活动任务锁定 Fast 且输出暂停时不显示过期速度", async ({ page }) => {
  await mockControlCenter(page, { fastSupported: true, outputStats: {
    estimatedTokens: 640, elapsedMs: 10_000, averageTokensPerSecond: 62.5, recentTokensPerSecond: 80,
  } });
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Fast 模式", exact: true })).toBeDisabled();
  const speed = page.getByLabel("Token 输出速度", { exact: true });
  await expect(speed).toContainText("≈ 80 tok/s");
  await expect(speed).toContainText("输出暂停");
  await expect(speed).not.toContainText("tok/s");
});

test("完成的回复显示并保留节点计算的平均输出速度", async ({ page }) => {
  await mockControlCenter(page, { idleConversation: true, outputStats: {
    estimatedTokens: 640, elapsedMs: 10_000, averageTokensPerSecond: 62.5, recentTokensPerSecond: 80,
  } });
  await page.goto("/");
  const speed = page.getByLabel("Token 输出速度", { exact: true });
  await expect(speed).toContainText("平均");
  await expect(speed).toContainText("≈ 62.5 tok/s");
  await expect(speed).toHaveAttribute("title", /估算/);
  await page.reload();
  await expect(speed).toContainText("≈ 62.5 tok/s");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test("首条消息创建会话后显示工具，再次新建时清空已发送的草稿", async ({ page }) => {
  const submissions: Array<{ prompt: string }> = [];
  await mockControlCenter(page, { unopenedNode: true });
  await page.route("**/api/nodes", (route) => route.fulfill({ json: {
    data: [{ ...node, capabilities: [CODEX_SIDE_CHAT_CAPABILITY, "terminal_pty_v1", "terminal_sessions_v1"] }],
  } }));
  await page.route("**/api/conversations/start", async (route) => {
    submissions.push(route.request().postDataJSON() as { prompt: string });
    await route.fulfill({ json: { conversation, run, deduplicated: false } });
  });

  await page.goto("/");
  await openNewChat(page);
  const chat = page.locator(".chat-pane");
  const conversationTools = [
    chat.getByRole("button", { name: "终端", exact: true }),
    chat.getByRole("button", { name: "临时提问", exact: true }),
    chat.getByRole("button", { name: /本会话文件/u }),
    chat.getByRole("button", { name: "上一条用户对话", exact: true }),
    chat.getByRole("button", { name: "下一条用户对话", exact: true }),
  ];
  for (const button of conversationTools) await expect(button).toHaveCount(0);
  const composer = page.locator(".composer textarea");
  await composer.fill("发送后不应重新出现的中文任务");
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  for (const button of conversationTools) await expect(button).toBeVisible();
  expect(submissions).toEqual([expect.objectContaining({ prompt: "发送后不应重新出现的中文任务" })]);
  expect(await page.evaluate(() => localStorage.getItem("controller-center:composer:qa-node:new"))).toBeNull();

  await openNewChat(page);
  await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
  for (const button of conversationTools) await expect(button).toHaveCount(0);
  await expect(composer).toHaveValue("");
});

test("加载和切换会话时保留各自未发送的输入草稿", async ({ page }, testInfo) => {
  await mockControlCenter(page, { idleConversation: true });
  await page.addInitScript(() => {
    localStorage.setItem("controller-center:composer:qa-node:new", "尚未发送的新会话草稿");
    localStorage.setItem("controller-center:composer:qa-node:qa-conversation", "历史会话里的未发送草稿");
  });

  await page.goto("/");
  const composer = page.locator(".composer textarea");
  await expect(composer).toHaveValue("历史会话里的未发送草稿");
  if (testInfo.project.name === "desktop") {
    const modifier = (await page.evaluate(() => navigator.platform.includes("Mac"))) ? "Meta" : "Control";
    const shortcut = `${modifier}+Shift+Enter`;
    const newButton = page.getByRole("button", { name: "新建会话" });
    await expect(newButton).toHaveAttribute("aria-keyshortcuts", shortcut);
    await composer.focus();
    await composer.dispatchEvent("compositionstart");
    await page.keyboard.press(shortcut);
    await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
    await composer.dispatchEvent("compositionend");
    await page.keyboard.press(shortcut);
    await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
    await expect(composer).toBeFocused();
    const draftRequestId = await page.evaluate(() => sessionStorage.getItem("controller-center:draft-request"));
    await newButton.focus();
    await page.keyboard.press(shortcut);
    await expect(composer).toBeFocused();
    expect(await page.evaluate(() => sessionStorage.getItem("controller-center:draft-request"))).toBe(draftRequestId);
  } else {
    await openNewChat(page);
  }
  await expect(composer).toHaveValue("尚未发送的新会话草稿");
  await expect(composer).toBeFocused();
  await composer.fill("继续编辑的新会话草稿");

  const historyButton = page.locator(".mobile-chat-topbar").getByRole("button", { name: "打开历史会话" });
  if (await historyButton.isVisible()) await historyButton.click();
  await page.locator(".conversation-card").filter({ hasText: conversation.title }).click();
  await expect(composer).toHaveValue("历史会话里的未发送草稿");
  expect(await page.evaluate(() => localStorage.getItem("controller-center:composer:qa-node:new"))).toBe("继续编辑的新会话草稿");

  await openNewChat(page);
  await expect(composer).toHaveValue("继续编辑的新会话草稿");
  await expect(composer).toBeFocused();
});

test("逗号和 Esc 在消息区与输入框间切换，只有新一次回车发送", async ({ page }) => {
  const submissions: Array<{ prompt: string }> = [];
  await mockControlCenter(page, { idleConversation: true });
  await page.route(`**/api/conversations/${conversation.id}/runs`, async (route) => {
    submissions.push(route.request().postDataJSON() as { prompt: string });
    await route.fulfill({ json: { run } });
  });

  await page.goto("/");
  const composer = page.locator(".composer textarea");
  const timeline = page.getByRole("region", { name: "对话消息", exact: true });
  await expect(composer).toBeEnabled();
  await page.evaluate(() => { if (document.activeElement instanceof HTMLElement) document.activeElement.blur(); });
  expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
  await page.keyboard.press(",");
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue("");
  await composer.fill("输入法选词中的任务");
  await composer.dispatchEvent("compositionstart");
  await composer.press("Escape");
  await expect(composer).toBeFocused();
  expect(await composer.evaluate((element) => element.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", bubbles: true, cancelable: true,
  })))).toBe(true);
  await composer.dispatchEvent("compositionend");
  for (const properties of [{ isComposing: true }, { keyCode: 229 }]) {
    expect(await composer.evaluate((element, properties) => element.dispatchEvent(new KeyboardEvent("keydown", {
      key: "Enter", bubbles: true, cancelable: true, ...properties,
    })), properties)).toBe(true);
  }
  await composer.press("Shift+Enter");
  await expect(composer).toHaveValue("输入法选词中的任务\n");

  const readingPosition = await timeline.evaluate((element) => element.scrollTop);
  await composer.press("Escape");
  await expect(timeline).toBeFocused();
  await expect(timeline).toHaveCSS("outline-style", "none");
  expect(await timeline.evaluate((element) => element.scrollTop)).toBe(readingPosition);
  await timeline.press("Enter");
  await expect(timeline).toBeFocused();
  await timeline.dispatchEvent("keydown", { key: "，", code: "Comma", keyCode: 229, isComposing: true });
  await expect(timeline).toBeFocused();
  await timeline.dispatchEvent("keydown", { key: "，", code: "Comma", keyCode: 229 });
  await expect(composer).toBeFocused();
  await composer.dispatchEvent("keyup", { key: "，", code: "Comma" });
  await composer.press("Escape");
  await page.keyboard.down(",");
  await expect(composer).toBeFocused();
  await page.keyboard.down(",");
  await page.keyboard.up(",");
  await expect(composer).toHaveValue("输入法选词中的任务\n");
  await composer.evaluate((input: HTMLTextAreaElement) => input.setSelectionRange(input.value.length, input.value.length));
  await page.keyboard.press(",");
  await expect(composer).toHaveValue("输入法选词中的任务\n,");
  await composer.press("ArrowLeft");
  expect(await composer.evaluate((input: HTMLTextAreaElement) => input.selectionStart)).toBe("输入法选词中的任务\n".length);
  await composer.dispatchEvent("keydown", { key: "Enter", code: "Enter", repeat: true });
  expect(submissions).toHaveLength(0);

  await composer.fill("已经完成选词的中文任务");
  await composer.press("Enter");
  await expect(composer).toHaveValue("");
  expect(submissions).toEqual([expect.objectContaining({ prompt: "已经完成选词的中文任务" })]);
  expect(await page.evaluate(() => localStorage.getItem("controller-center:composer:qa-node:qa-conversation"))).toBeNull();
});

for (const idleConversation of [true, false]) {
  test(`${idleConversation ? "发送消息" : "追加指令"}失败保留草稿且成功时只清除已发送内容`, async ({ page }) => {
    let submissionCount = 0;
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    await mockControlCenter(page, { idleConversation });
    const endpoint = idleConversation ? `conversations/${conversation.id}/runs` : `runs/${run.id}/steer`;
    await page.route(`**/api/${endpoint}`, async (route) => {
      submissionCount += 1;
      if (submissionCount === 1) {
        await route.fulfill({ status: 503, json: { error: "发送暂时失败" } });
      } else {
        if (submissionCount === 2) await responseGate;
        await route.fulfill({ json: { run } });
      }
    });

    await page.goto("/");
    const composer = page.locator(".composer textarea");
    const sendButton = page.locator(".send-button");
    await composer.fill("失败后可以重试的消息");
    await sendButton.click();
    await expect(page.locator(".timeline .run-error")).toContainText("发送暂时失败");
    await expect(composer).toHaveValue("失败后可以重试的消息");
    expect(await page.evaluate(() => localStorage.getItem("controller-center:composer:qa-node:qa-conversation"))).toBe("失败后可以重试的消息");

    await sendButton.click();
    await expect.poll(() => submissionCount).toBe(2);
    await composer.fill("等待发送结果时输入的新草稿");
    await composer.press("Enter");
    expect(submissionCount).toBe(2);
    releaseResponse();
    await expect(sendButton).toBeEnabled();
    await expect(composer).toHaveValue("等待发送结果时输入的新草稿");
    expect(await page.evaluate(() => localStorage.getItem("controller-center:composer:qa-node:qa-conversation"))).toBe("等待发送结果时输入的新草稿");

    await sendButton.click();
    await expect(composer).toHaveValue("");
    expect(submissionCount).toBe(3);
    expect(await page.evaluate(() => localStorage.getItem("controller-center:composer:qa-node:qa-conversation"))).toBeNull();
  });
}

test("同工作区已有任务时确认后才并发启动", async ({ page }, testInfo) => {
  const createdConversation = {
    ...conversation,
    id: "workspace-concurrent-conversation",
    title: "同工作区并发任务",
  };
  const createdRun = { ...run, id: "workspace-concurrent-run", conversationId: createdConversation.id };
  const submissions: Array<Record<string, unknown>> = [];
  let conversationCreated = false;

  await page.addInitScript((nodeId) => {
    sessionStorage.setItem("controller-center:selected-node", nodeId);
    sessionStorage.removeItem("controller-center:selected-conversation");
  }, node.id);

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node] } });
    } else if (url.pathname === "/api/conversations" && url.searchParams.has("nodeId")) {
      await route.fulfill({ json: { data: conversationCreated ? [createdConversation] : [] } });
    } else if (url.pathname === "/api/conversations/start") {
      const submission = route.request().postDataJSON() as Record<string, unknown>;
      submissions.push(submission);
      if (submission.allowWorkspaceConcurrency !== true) {
        await route.fulfill({ status: 409, json: { code: "workspace_busy", error: "工作空间已有正在运行或排队的任务" } });
      } else {
        conversationCreated = true;
        await route.fulfill({ json: { conversation: createdConversation, run: createdRun, deduplicated: false } });
      }
    } else if (url.pathname === `/api/conversations/${createdConversation.id}`) {
      await route.fulfill({ json: {
        conversation: createdConversation,
        runs: [createdRun],
        messages: [],
        attachments: [],
        approvals: [],
        messagePage: { hasMore: false, before: null },
      } });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  if (testInfo.project.name !== "desktop") {
    const historyPane = page.locator(".conversations-pane");
    await expect(historyPane).toBeVisible();
    await historyPane.getByRole("button", { name: "新建会话" }).click();
  }
  const composer = page.locator(".composer textarea");
  await composer.fill("允许同工作区并发执行这个任务");
  await page.getByRole("button", { name: "发送" }).click();

  const dialog = page.getByRole("dialog", { name: "当前工作区已有任务" });
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText("Controller Center");
  await expect(dialog).toContainText("/workspace/controller-center");
  await expect(dialog).toContainText("文件覆盖、补丁冲突或测试结果互相影响");
  await expect(composer).toHaveValue("允许同工作区并发执行这个任务");
  expect(submissions).toHaveLength(1);
  expect(submissions[0]?.allowWorkspaceConcurrency).toBeUndefined();

  await expect(dialog.getByRole("button", { name: "仍然继续" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect.poll(() => submissions.length).toBe(2);
  expect(submissions[1]?.allowWorkspaceConcurrency).toBe(true);
  expect(submissions[1]?.clientRequestId).toBe(submissions[0]?.clientRequestId);
  await expect(dialog).toBeHidden();
});

test("新会话创建结果不会抢占用户后来选择的会话", async ({ page }, testInfo) => {
  const existingConversation = {
    ...conversation,
    id: "existing-conversation",
    title: "用户后来选择的会话",
    latestRunStatus: "completed",
  };
  const createdConversation = {
    ...conversation,
    id: "delayed-created-conversation",
    title: "延迟创建的会话",
  };
  const createdRun = { ...run, id: "delayed-created-run", conversationId: createdConversation.id };
  let conversationCreated = false;

  await page.addInitScript((nodeId) => {
    sessionStorage.setItem("controller-center:selected-node", nodeId);
    sessionStorage.removeItem("controller-center:selected-conversation");
  }, node.id);

  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true, expiresAt: "2026-10-10T00:00:00.000Z" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node] } });
    } else if (url.pathname === "/api/conversations" && url.searchParams.has("nodeId")) {
      await route.fulfill({ json: { data: conversationCreated ? [createdConversation, existingConversation] : [existingConversation] } });
    } else if (url.pathname === "/api/conversations/start") {
      await new Promise((resolve) => setTimeout(resolve, 450));
      conversationCreated = true;
      await route.fulfill({ json: { conversation: createdConversation, run: createdRun, deduplicated: false } });
    } else if (url.pathname === `/api/conversations/${existingConversation.id}`) {
      await route.fulfill({ json: { conversation: existingConversation, runs: [], messages: [], attachments: [], approvals: [] } });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  if (testInfo.project.name !== "desktop") {
    const historyPane = page.locator(".conversations-pane");
    await expect(historyPane).toBeVisible();
    await expect(page.locator(".chat-pane")).toBeVisible();
    await expect(page.getByRole("button", { name: "关闭历史会话" })).toBeVisible();
    await page.screenshot({ path: `/tmp/controller-center-history-${testInfo.project.name}.png`, fullPage: true });
    await historyPane.getByRole("button", { name: "新建会话" }).click();
    await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
    const draftAlignment = await page.locator(".draft-welcome").evaluate((element) => {
      const graphic = element.querySelector(".empty-visual")!.getBoundingClientRect();
      const timeline = element.closest(".timeline")!.getBoundingClientRect();
      return Math.abs(graphic.left + graphic.width / 2 - (timeline.left + timeline.width / 2));
    });
    expect(draftAlignment).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `/tmp/controller-center-draft-${testInfo.project.name}.png`, fullPage: true });
  }
  await expect(page.getByRole("combobox", { name: "选择工作空间" })).toHaveValue("qa-workspace");
  await page.locator(".composer textarea").fill("创建一个后台会话");
  await page.getByRole("button", { name: "发送" }).click();

  if (testInfo.project.name !== "desktop") await page.getByRole("button", { name: "打开历史会话" }).click();
  await page.locator(".conversation-card").filter({ hasText: existingConversation.title }).click();
  await expect(page.locator(".chat-title strong")).toHaveText(existingConversation.title);

  await page.waitForTimeout(800);
  await expect(page.locator(".chat-title strong")).toHaveText(existingConversation.title);
  await expect(page.locator(".conversation-card").filter({ hasText: createdConversation.title })).not.toHaveClass(/selected/);
});

test("未认证访问会进入 Token 登录且登录后不在浏览器保存原始 Token", async ({ page }) => {
  let authenticated = false;
  let submittedToken = "";
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated } });
    } else if (url.pathname === "/api/auth/login") {
      submittedToken = (route.request().postDataJSON() as { token: string }).token;
      authenticated = submittedToken === "cca_test-admin-token";
      await route.fulfill({ status: authenticated ? 200 : 401, json: authenticated ? { authenticated: true } : { error: "管理员 Token 无效" } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes" || url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  await expect(page.getByRole("heading", { name: "登录控制中心" })).toBeVisible();
  await page.getByLabel("管理员 Token").fill("cca_test-admin-token");
  await page.getByRole("button", { name: "进入控制中心" }).click();
  await expect(page.locator(".nodes-pane")).toBeVisible();
  expect(submittedToken).toBe("cca_test-admin-token");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain("cca_test-admin-token");
});

test("安装包要求明确选择系统且 macOS 下载不会回退到 Linux", async ({ page }) => {
  await mockControlCenter(page);
  const linux = {
    available: true, version: "0.3.16", target: "linux-x64-glibc", size: 100,
    fileName: "controller-center-agent-v0.3.16-linux-x64-glibc.tar.gz", sha256: "test", builtAt: now,
  };
  const macOS = { ...linux, target: "darwin-arm64", fileName: "controller-center-agent-v0.3.16-darwin-arm64.tar.gz" };
  let hasMacOS = false;
  const requestedTargets: string[] = [];
  await page.route("**/api/agent-package**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/download")) {
      const target = url.searchParams.get("target") ?? "";
      requestedTargets.push(target);
      const fileName = target === macOS.target ? macOS.fileName : linux.fileName;
      await route.fulfill({ contentType: "application/gzip", headers: { "Content-Disposition": `attachment; filename="${fileName}"` }, body: "test-agent-package" });
    } else await route.fulfill({ json: { package: linux, packages: hasMacOS ? [linux, macOS] : [linux] } });
  });
  await page.goto("/");
  const openSettings = () => page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await openSettings();
  await page.getByRole("button", { name: "节点接入", exact: true }).click();
  const target = page.getByRole("combobox", { name: "Agent 安装目标" });
  const downloadButton = page.getByRole("button", { name: "下载客户端", exact: true });
  await expect(target).toHaveValue("");
  await expect(downloadButton).toBeDisabled();
  await expect(page.getByText(/目前仅提供 Linux 安装包/)).toBeVisible();
  await target.selectOption(linux.target);
  await expect(downloadButton).toBeEnabled();
  let download = page.waitForEvent("download");
  await downloadButton.click();
  expect((await download).suggestedFilename()).toBe(linux.fileName);

  await page.getByRole("button", { name: "关闭设置" }).click();
  hasMacOS = true;
  await openSettings();
  await page.getByRole("button", { name: "节点接入", exact: true }).click();
  await expect(downloadButton).toBeDisabled();
  await target.selectOption(macOS.target);
  await expect(page.getByText('macOS 待实机验证', { exact: true })).toBeVisible();
  await page.locator('.agent-package-details summary').click();
  await expect(page.getByText(macOS.fileName, { exact: true })).toBeVisible();
  await expect(page.getByText(/目前仅提供 Linux 安装包/)).toHaveCount(0);
  download = page.waitForEvent("download");
  await downloadButton.click();
  expect((await download).suggestedFilename()).toBe(macOS.fileName);
  expect(requestedTargets).toEqual([linux.target, macOS.target]);
});

test('安装包可复制跨设备下载链接和 wget 命令并展示 macOS 实机反馈', async ({ page }) => {
  await mockControlCenter(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => {
      (window as unknown as { packageClipboard: string }).packageClipboard = text;
    } } });
  });
  const linux = { available: true, version: '0.3.22', target: 'linux-x64-glibc', size: 100,
    fileName: 'controller-center-agent-v0.3.22-linux-x64-glibc.tar.gz', sha256: 'test', builtAt: now };
  const mac = { ...linux, target: 'darwin-arm64', fileName: 'controller-center-agent-v0.3.22-darwin-arm64.tar.gz',
    sha256: '3988ed0d267a4e47cd7c77eb5557a8dffcd5c0e79d73e6fe2e427d66baad22ed' };
  const requestedTargets: string[] = []; let downloads = 0;
  let downloadUrl = '';
  await page.route('**/api/agent-package**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/agent-package/download-link') {
      const target = route.request().postDataJSON().target; requestedTargets.push(target);
      const fileName = target === mac.target ? mac.fileName : linux.fileName;
      downloadUrl = `${url.origin}/api/agent-package/shared/test-ticket/${fileName}`;
      await route.fulfill({ json: { url: downloadUrl, fileName, expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString() } });
    } else if (url.pathname.endsWith('/download')) { downloads++; await route.fulfill({ body: 'package' }); }
    else await route.fulfill({ json: { package: linux, packages: [linux, mac] } });
  });
  await page.goto('/');
  await page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await page.getByRole('button', { name: '节点接入', exact: true }).click();
  const copy = page.getByRole('button', { name: '复制下载链接', exact: true });
  await expect(copy).toBeDisabled();
  await page.getByRole('combobox', { name: 'Agent 安装目标' }).selectOption(mac.target);
  await expect(page.getByText('macOS 已实机测试', { exact: true })).toBeVisible();
  await expect(page.getByText('macOS 待实机验证', { exact: true })).toHaveCount(0);
  const layout = await page.locator('.enrollment-settings').evaluate(section => {
    const packageCard = section.querySelector('.agent-package-card')!.getBoundingClientRect();
    const firstNode = section.querySelector('.enrollment-nodes article')!.getBoundingClientRect();
    return { packageHeight: packageCard.height, firstNodeTop: firstNode.top - section.getBoundingClientRect().top,
      firstNodeVisible: firstNode.bottom <= section.getBoundingClientRect().bottom };
  });
  expect(layout.packageHeight).toBeLessThan(160);
  expect(layout.firstNodeTop).toBeLessThan(300);
  expect(layout.firstNodeVisible).toBe(true);
  await expect(page.locator('.enrollment-history')).toHaveCount(0);
  await copy.click();
  await expect(page.getByRole('status', { name: '' }).filter({ hasText: '下载链接已复制' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '客户端临时下载链接' })).toBeHidden();
  await page.locator('.agent-package-link summary').click();
  await expect(page.getByRole('textbox', { name: '客户端临时下载链接' })).toHaveValue(downloadUrl);
  expect(await page.evaluate(() => (window as unknown as { packageClipboard: string }).packageClipboard)).toBe(downloadUrl);
  const clearProxy = page.getByRole('checkbox', { name: '清除代理环境变量' });
  const copyWget = page.getByRole('button', { name: '复制 wget 命令' });
  await expect(clearProxy).toBeChecked();
  await copyWget.click();
  expect(await page.evaluate(() => (window as unknown as { packageClipboard: string }).packageClipboard)).toBe(
    `env -u http_proxy -u https_proxy -u all_proxy -u no_proxy -u HTTP_PROXY -u HTTPS_PROXY -u ALL_PROXY -u NO_PROXY wget -O '${mac.fileName}' '${downloadUrl}'`,
  );
  const copiedWgetNotice = page.getByText('wget 命令已复制', { exact: true });
  await expect(copiedWgetNotice).toBeVisible();
  const firstNotice = await copiedWgetNotice.elementHandle();
  await copyWget.click();
  await expect.poll(() => firstNotice.evaluate((element) => element.isConnected)).toBe(false);
  await expect(copiedWgetNotice).toHaveCSS('animation-name', 'agent-package-copy-flash');
  await clearProxy.uncheck();
  await copyWget.click();
  expect(await page.evaluate(() => (window as unknown as { packageClipboard: string }).packageClipboard)).toBe(`wget -O '${mac.fileName}' '${downloadUrl}'`);
  expect(requestedTargets).toEqual([mac.target]); expect(downloads).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: `/tmp/controller-center-package-links-${page.viewportSize()!.width}.png`, fullPage: true });
  await page.getByRole('combobox', { name: 'Agent 安装目标' }).selectOption(linux.target);
  await expect(page.getByRole('textbox', { name: '客户端临时下载链接' })).toHaveCount(0);
  await expect(page.getByText('macOS 已实机测试', { exact: true })).toHaveCount(0);
});

test('安装包复制权限被拒时保留手动链接且生成失败显示原因', async ({ page }) => {
  await mockControlCenter(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async () => { throw new DOMException('denied', 'NotAllowedError'); } } });
  });
  const descriptor = { available: true, version: '0.3.18', target: 'darwin-arm64', size: 100,
    fileName: 'controller-center-agent-v0.3.18-darwin-arm64.tar.gz', sha256: 'test', builtAt: now };
  let fail = false;
  await page.route('**/api/agent-package**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith('/download-link')) {
      if (fail) await route.fulfill({ status: 503, json: { error: '下载服务暂不可用' } });
      else await route.fulfill({ json: { url: `${url.origin}/api/agent-package/shared/manual/${descriptor.fileName}`, fileName: descriptor.fileName, expiresAt: new Date(Date.now() + 3600000).toISOString() } });
    } else await route.fulfill({ json: { package: descriptor, packages: [descriptor] } });
  });
  await page.goto('/');
  await page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await page.getByRole('button', { name: '节点接入', exact: true }).click();
  await page.getByRole('combobox', { name: 'Agent 安装目标' }).selectOption(descriptor.target);
  const copy = page.getByRole('button', { name: '复制下载链接', exact: true });
  await copy.click();
  await expect(page.getByText('链接已生成，请从下方手动复制', { exact: true })).toBeVisible();
  const input = page.getByRole('textbox', { name: '客户端临时下载链接' }); await expect(input).toBeVisible();
  await input.focus();
  expect(await input.evaluate((element: HTMLInputElement) => element.selectionEnd! - element.selectionStart!)).toBe((await input.inputValue()).length);
  fail = true; await copy.click();
  await expect(page.locator('.workspace-settings-error')).toContainText('下载服务暂不可用');
  await expect(copy).toBeEnabled();
});

test("主题默认自适应，时区、桌面快捷切换和终端设置可保留", async ({ page }, testInfo) => {
  await mockControlCenter(page);
  await page.clock.setFixedTime(new Date("2026-12-20T13:00:00Z"));
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/");

  const root = page.locator("html");
  const toolbarColor = page.locator('meta[name="theme-color"]');
  const settings = page.getByRole("dialog", { name: "设置" });
  const openAppearance = async () => {
    await page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
    await settings.getByRole("button", { name: "外观" }).click();
  };

  await expect(root).toHaveCSS("color-scheme", "dark");
  await expect(toolbarColor).toHaveAttribute("content", "#10151e");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(16, 21, 30)");
  await expect(page.locator(".chat-pane")).toHaveCSS("background-color", "rgb(16, 21, 30)");
  await expect(root).toHaveAttribute("data-terminal-theme", "dark");

  await openAppearance();
  const auto = settings.getByRole("radio", { name: "自适应" });
  const timeZone = settings.getByRole("combobox", { name: "时区" });
  const save = settings.getByRole("button", { name: "保存设置" });
  const cancel = settings.getByRole("button", { name: "取消", exact: true });
  const terminalTheme = settings.getByRole("group", { name: "终端主题" });
  const follow = terminalTheme.getByRole("radio", { name: "跟随界面" });
  await expect(auto).toBeChecked();
  await expect(follow).toBeChecked();
  await expect(timeZone).toHaveValue("Asia/Shanghai");
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(save).toBeDisabled();
  await timeZone.selectOption("UTC");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(save).toBeEnabled();
  await cancel.click();
  await expect(settings).toBeHidden();
  await openAppearance();
  await expect(timeZone).toHaveValue("Asia/Shanghai");
  await expect(save).toBeDisabled();
  await timeZone.selectOption("UTC");
  await save.click();
  await expect(settings).toBeHidden();
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveAttribute("data-terminal-theme", "light");
  await page.reload();
  await openAppearance();
  await expect(auto).toBeChecked();
  await expect(timeZone).toHaveValue("UTC");
  await expect(root).toHaveAttribute("data-theme", "light");
  await timeZone.selectOption("Asia/Shanghai");
  await save.click();
  await expect(root).toHaveAttribute("data-theme", "dark");

  if (testInfo.project.name === "desktop") {
    const footer = page.locator(".node-footer");
    const day = footer.getByRole("button", { name: "切换到日间模式" });
    await expect(day).toHaveAttribute("title", "切换到日间模式");
    await day.click();
    await expect(root).toHaveCSS("color-scheme", "light");
    await page.reload();
    await expect(root).toHaveCSS("color-scheme", "light");
    await page.getByRole("button", { name: "折叠节点栏" }).click();
    const night = footer.getByRole("button", { name: "切换到夜间模式" });
    await expect(night).toBeVisible();
    await night.press("Enter");
    await expect(root).toHaveCSS("color-scheme", "dark");
    await page.getByRole("button", { name: "展开节点栏" }).click();
  } else {
    await expect(page.locator(".theme-toggle")).toBeHidden();
  }

  await openAppearance();
  await expect(settings).toHaveCSS("background-color", "rgb(26, 33, 45)");
  await expect(settings.getByRole("radio", { name: testInfo.project.name === "desktop" ? "夜间模式" : "自适应" })).toBeChecked();
  await expect(follow).toBeChecked();
  await terminalTheme.getByRole("radio", { name: "白底" }).check();
  await expect(root).toHaveAttribute("data-terminal-theme", "dark");
  await expect(root).toHaveCSS("color-scheme", "dark");

  await settings.getByRole("radio", { name: "日间模式" }).check();
  await expect(root).toHaveAttribute("data-theme", "dark");
  await save.click();
  await expect(root).toHaveAttribute("data-terminal-theme", "light");
  await expect(toolbarColor).toHaveAttribute("content", "#f4f7fb");
  await page.reload();
  await expect(root).toHaveCSS("color-scheme", "light");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(244, 247, 251)");
  await openAppearance();
  await expect(settings).toHaveCSS("background-color", "rgb(255, 255, 255)");
  await expect(settings.getByRole("radio", { name: "日间模式" })).toBeChecked();
  await expect(terminalTheme.getByRole("radio", { name: "白底" })).toBeChecked();
  await terminalTheme.getByRole("radio", { name: "黑底" }).check();
  await save.click();
  await expect(root).toHaveCSS("color-scheme", "light");
  await expect(root).toHaveAttribute("data-terminal-theme", "dark");
  await openAppearance();
  await follow.check();
  await settings.getByRole("radio", { name: "夜间模式" }).check();
  await save.click();
  await expect(root).toHaveCSS("color-scheme", "dark");
  await openAppearance();
  await expect(follow).toBeChecked();
});

test("自适应跨过东八区昼夜分界时立即切换界面和终端", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "按同一时钟逻辑验证一次");
  await mockControlCenter(page);
  await page.clock.install({ time: new Date("2026-12-20T22:58:50Z") });
  await page.goto("/");
  const root = page.locator("html");
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveAttribute("data-terminal-theme", "dark");
  await page.clock.fastForward(2 * 60_000);
  await expect(root).toHaveAttribute("data-theme", "light");
  await expect(root).toHaveAttribute("data-terminal-theme", "light");
  await page.clock.fastForward(12 * 60 * 60_000);
  await expect(root).toHaveAttribute("data-theme", "dark");
  await expect(root).toHaveAttribute("data-terminal-theme", "dark");
});

test("设置页在列表展示注册 Token、状态和到期倒计时", async ({ page }) => {
  const registrationToken = "cce_00000000-0000-4000-8000-000000000001.test-registration-secret-value";
  let created = false;
  let registrationStatus: "pending" | "used" = "pending";
  const expiresAt = new Date(Date.now() + 15_000).toISOString();
  const enrollment = () => ({
    id: "00000000-0000-4000-8000-000000000001",
    token: registrationToken,
    status: registrationStatus,
    createdAt: now,
    expiresAt,
    usedAt: registrationStatus === "used" ? now : null,
    nodeId: registrationStatus === "used" ? node.id : null,
  });
  await page.route("**/api/**", async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === "/api/auth/session") {
      await route.fulfill({ json: { authenticated: true } });
    } else if (url.pathname === "/api/stream") {
      await route.fulfill({ status: 200, contentType: "text/event-stream", body: "event: ready\ndata: {}\n\n" });
    } else if (url.pathname === "/api/nodes") {
      await route.fulfill({ json: { data: [node] } });
    } else if (url.pathname === "/api/conversations") {
      await route.fulfill({ json: { data: [conversation] } });
    } else if (url.pathname === `/api/conversations/${conversation.id}`) {
      await route.fulfill({ json: { conversation, runs: [], messages: [], attachments: [], approvals: [] } });
    } else if (url.pathname === "/api/approvals") {
      await route.fulfill({ json: { data: [] } });
    } else if (url.pathname === "/api/settings") {
      await route.fulfill({ json: { settings: { defaultModel: null, defaultEffort: null } } });
    } else if (url.pathname === "/api/task-center") {
      await route.fulfill({ json: { data: [], unreadCount: 0 } });
    } else if (url.pathname === "/api/agent-package/download") {
      await route.fulfill({
        contentType: "application/gzip",
        headers: { "Content-Disposition": "attachment; filename=\"controller-center-agent-v0.3.13.tar.gz\"" },
        body: "portable-agent-package",
      });
    } else if (url.pathname === "/api/agent-package") {
      await route.fulfill({ json: { package: {
        available: true,
        version: "0.3.13",
        fileName: "controller-center-agent-v0.3.13.tar.gz",
        size: 580_000,
        sha256: "cb9bd8bd4ff984ee13b78a4f9b1ff9a72b950ed2a468d69e20fc0abe1bda2aa6",
        builtAt: now,
      } } });
    } else if (url.pathname === "/api/enrollment-tokens" && route.request().method() === "POST") {
      created = true;
      await route.fulfill({ status: 201, json: { enrollment: enrollment(), token: registrationToken } });
    } else if (url.pathname === "/api/enrollment-tokens") {
      await route.fulfill({ json: { data: created ? [enrollment()] : [], lifetimeSeconds: 600 } });
    } else {
      await route.fulfill({ status: 204 });
    }
  });

  await page.goto("/");
  await page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await page.getByRole("button", { name: "节点接入" }).click();
  await expect(page.getByText("v0.3.13 · 566 KB", { exact: true })).toBeVisible();
  const downloadStarted = page.waitForEvent("download");
  await page.getByRole("button", { name: "下载客户端" }).click();
  await expect((await downloadStarted).suggestedFilename()).toBe("controller-center-agent-v0.3.13.tar.gz");
  await page.getByRole("button", { name: "生成注册 Token" }).click();
  await expect(page.getByRole("dialog", { name: "一次性注册 Token" })).toHaveCount(0);
  await expect(page.getByText(registrationToken)).toBeVisible();
  await expect(page.getByText("未注册", { exact: true })).toBeVisible();
  await expect(page.getByText(/剩余 0:(0[1-9]|1[0-5])/)).toBeVisible();
  await expect(page.getByRole("button", { name: "复制", exact: true })).toBeVisible();

  registrationStatus = "used";
  await expect(page.getByText("已注册", { exact: true })).toBeVisible({ timeout: 12_000 });
  await expect(page.getByText(registrationToken)).toHaveCount(0, { timeout: 8_000 });
  await expect(page.locator('.enrollment-history')).toHaveCount(0);
});

test("删除和撤销作用于整台机器，删除需要输入节点名称并清理全部会话", async ({ page }) => {
  await mockControlCenter(page);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => {
      (window as unknown as { nodeClipboard: string }).nodeClipboard = text;
    } } });
  });
  let deleted = false;
  const deleteBodies: unknown[] = [];
  const claudeEntry = {
    ...node, id: "qa-node-claude", runtime: "claude", codexVersion: "2.1.310 (Claude Code)", activeRuns: 0, accessMode: "enrolled",
  };
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: deleted ? [] : [claudeEntry, { ...node, accessMode: "enrolled" }] } });
  });
  await page.route(`**/api/nodes/${node.id}`, async (route) => {
    if (route.request().method() !== "DELETE") return route.fallback();
    deleteBodies.push(route.request().postDataJSON());
    if (deleteBodies.length === 1) {
      await route.fulfill({ status: 409, json: { error: "这台机器上有 1 个任务正在运行，请先中止后再删除" } });
      return;
    }
    deleted = true;
    await route.fulfill({ status: 204 });
  });
  await page.goto("/");
  await page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await page.getByRole("button", { name: "节点接入", exact: true }).click();
  const nodeList = page.locator(".enrollment-nodes");
  // One machine row lists both runtimes, Codex first.
  await expect(nodeList.locator("article")).toHaveCount(1);
  await expect(nodeList.locator(".enrollment-node-runtime")).toHaveText([/^Codex codex-cli/, /^Claude 2\.1\.310/]);
  await nodeList.screenshot({ path: `/tmp/controller-center-node-actions-${page.viewportSize()!.width}.png` });
  await nodeList.getByRole("button", { name: "仅撤销", exact: true }).click();
  await expect(nodeList).toContainText("这台机器上的 Codex、Claude 节点都会立即断开，节点与会话记录保留");
  await nodeList.getByRole("button", { name: "取消", exact: true }).click();
  await nodeList.getByRole("button", { name: "删除", exact: true }).click();

  const dialog = page.getByRole("alertdialog", { name: `删除节点“${node.name}”？` });
  await expect(dialog).toContainText("撤销这台机器的接入凭证，Codex、Claude 节点都会立即断开");
  await expect(dialog).toContainText("全部会话（2 个）");
  const confirm = dialog.getByRole("button", { name: "撤销并删除" });
  const input = dialog.getByRole("textbox", { name: "输入节点名称以确认删除" });
  await expect(input).toBeFocused();
  await expect(confirm).toBeDisabled();
  await input.fill("其他节点");
  await expect(confirm).toBeDisabled();
  const copyName = dialog.getByRole("button", { name: "复制节点名称" });
  await copyName.click();
  await expect(copyName).toHaveText("已复制");
  expect(await page.evaluate(() => (window as unknown as { nodeClipboard: string }).nodeClipboard)).toBe(node.name);
  await input.fill(` ${node.name} `);
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog.getByText("这台机器上有 1 个任务正在运行，请先中止后再删除")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await page.screenshot({ path: `/tmp/controller-center-delete-node-${page.viewportSize()!.width}.png` });

  // Escape closes only the confirmation, not the settings panel.
  await input.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();

  await nodeList.getByRole("button", { name: "删除", exact: true }).click();
  await input.fill(node.name);
  await input.press("Enter");
  await expect(dialog).toHaveCount(0);
  await expect(nodeList).toHaveCount(0);
  expect(deleteBodies).toEqual([{ confirmName: node.name }, { confirmName: node.name }]);
});

test("单独移除运行时默认保留历史，并可恢复接入", async ({ page }) => {
  await mockControlCenter(page);
  const codex = { ...node, accessMode: "enrolled" };
  const claude = { ...node, id: "qa-node-claude", runtime: "claude", accessMode: "enrolled", activeRuns: 0 };
  let removed = false;
  const choices: boolean[] = [];
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: {
      data: removed ? [codex] : [codex, claude],
      removedRuntimes: removed ? [{ ...claude, status: "offline", runtimeRemovedAt: now }] : [],
    } });
  });
  await page.route(`**/api/nodes/${claude.id}/runtime/remove`, async (route) => {
    expect(route.request().method()).toBe("POST");
    choices.push(route.request().postDataJSON().keepHistory);
    removed = true;
    await route.fulfill({ status: 204 });
  });
  await page.route(`**/api/nodes/${claude.id}/runtime/restore`, async (route) => {
    expect(route.request().method()).toBe("POST");
    removed = false;
    await route.fulfill({ status: 204 });
  });

  await page.goto("/");
  await page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await page.getByRole("button", { name: "节点接入", exact: true }).click();
  const list = page.locator(".enrollment-nodes");
  await list.getByRole("button", { name: "移除 Claude" }).click();
  const dialog = page.getByRole("alertdialog", { name: /移除.*Claude/ });
  const keepHistory = dialog.getByRole("checkbox", { name: "保留会话历史" });
  await expect(keepHistory).toBeChecked();
  await expect(keepHistory).toHaveCSS("width", "16px");
  await expect(keepHistory).toHaveCSS("height", "16px");
  await expect(dialog.getByRole("button", { name: "取消", exact: true })).toBeFocused();
  await dialog.getByRole("button", { name: "确认移除" }).click();
  const restore = list.getByRole("button", { name: "恢复 Claude 接入" });
  await expect(restore).toBeVisible();
  await expect(list.getByRole("button", { name: "移除 Codex" })).toBeVisible();
  await expect(list.locator(".enrollment-node-runtime").filter({ hasText: /^Codex/ })).toContainText("在线");
  await restore.click();
  await expect(list.getByRole("status")).toHaveCount(0);
  await expect(page.getByText("已恢复 Claude 接入，请在节点上启动 Agent。")).toBeVisible();

  await list.getByRole("button", { name: "移除 Claude" }).click();
  await expect(keepHistory).toBeChecked();
  await dialog.getByText("保留会话历史", { exact: true }).click();
  await expect(keepHistory).not.toBeChecked();
  await expect(dialog.getByText("此运行时在控制中心的会话、消息、任务和附件将永久删除。")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
  await dialog.getByRole("button", { name: "移除并删除历史" }).click();
  await expect(restore).toBeVisible();
  expect(choices).toEqual([true, false]);
});

test("左侧节点栏标出已撤销接入的节点", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "节点栏标记在桌面验证一次");
  await mockControlCenter(page);
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, status: "offline", accessMode: "revoked" }] } });
  });
  await page.goto("/");
  const badge = page.locator(".node-list .node-revoked-badge");
  await expect(badge).toHaveText("已撤销");
  await expect(badge).toHaveAttribute("title", /设置 → 节点接入中删除/);
  // A revoked node can no longer run anything, so its stale permission badge is hidden.
  await expect(page.locator(".node-list .node-permission-badge")).toHaveCount(0);
  await page.locator(".node-list").screenshot({ path: "/tmp/controller-center-revoked-node.png" });
});

test("节点用官方标志区分 Codex 与 Claude 运行时", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "节点栏标志在桌面验证展开与收起两种状态");
  await mockControlCenter(page);
  const claudeNode = {
    ...node, id: "claude-node", name: "Claude 工作站", reportedName: "claude-node", runtime: "claude",
    codexVersion: "2.1.310 (Claude Code)", permissionMode: "workspace-write", activeRuns: 0, workspaces: [],
  };
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [node, claudeNode] } });
  });
  await page.goto("/");
  const cards = page.locator(".node-list .node-card");
  await expect(cards.nth(0).locator(".node-main .runtime-icon-codex")).toBeVisible();
  await expect(cards.nth(0).locator(".node-main small")).toContainText("Codex");
  await expect(cards.nth(1).locator(".node-main .runtime-icon-claude")).toBeVisible();
  await expect(cards.nth(1).locator(".node-main small")).toContainText("Claude");
  await page.locator(".node-list").screenshot({ path: "/tmp/controller-center-runtime-icons.png" });
  await page.getByRole("button", { name: "折叠节点栏" }).click();
  await expect(cards.nth(1).locator(".node-identity-runtime .runtime-icon-claude")).toBeVisible();
  await expect(cards.nth(1).locator(".node-identity")).toHaveAttribute("title", /Claude/);
  await page.locator(".node-list").screenshot({ path: "/tmp/controller-center-runtime-icons-collapsed.png" });
});

test("Codex 与 Claude 分别设置对话默认值，工作空间按机器管理", async ({ page }) => {
  await mockControlCenter(page);
  const efforts = ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({ reasoningEffort }));
  const claudeEntry = {
    ...node, id: "qa-node-claude", runtime: "claude", codexVersion: "2.1.311 (Claude Code)", activeRuns: 0,
    models: [
      { id: "default", displayName: "Default (recommended)", isDefault: true, supportedReasoningEfforts: efforts },
      { id: "opus", displayName: "Opus 5.5", isDefault: false, supportedReasoningEfforts: efforts },
    ],
  };
  const shared = { ...node.workspaces[0], id: "shared", name: "Shared repo", path: "/workspace/shared", source: "web", isDefault: false, conversationCount: 2 };
  const claudeStartup = { ...node.workspaces[0], id: "claude-start", nodeId: claudeEntry.id, name: "Claude start", path: "/workspace/claude", conversationCount: 0 };
  const settingsUpdates: unknown[] = [];
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [node, claudeEntry] } });
  });
  await page.route(`**/api/nodes/${node.id}/workspaces*`, async (route) => {
    await route.fulfill({ json: { data: [node.workspaces[0], shared] } });
  });
  await page.route(`**/api/nodes/${claudeEntry.id}/workspaces*`, async (route) => {
    await route.fulfill({ json: { data: [claudeStartup, { ...shared, nodeId: claudeEntry.id }] } });
  });
  await page.route("**/api/settings", async (route) => {
    if (route.request().method() === "PATCH") {
      settingsUpdates.push(route.request().postDataJSON());
      await route.fulfill({ json: { settings: route.request().postDataJSON() } });
      return;
    }
    await route.fulfill({ json: { settings: { defaultModel: "gpt-6-astra", defaultEffort: "high", claudeDefaultModel: "opus", claudeDefaultEffort: "xhigh" } } });
  });
  await page.goto("/");
  const openSettings = () => page.locator('button[aria-label="设置"]:visible, button[title="设置"]:visible').first().click();
  await openSettings();

  // Each runtime picks from the models its own nodes report.
  const codex = page.getByRole("region", { name: "Codex 对话默认值" });
  const claude = page.getByRole("region", { name: "Claude 对话默认值" });
  await expect(codex.getByRole("combobox", { name: "Codex 默认模型" })).toHaveValue("gpt-6-astra");
  await expect(claude.getByRole("combobox", { name: "Claude 默认模型" })).toHaveValue("opus");
  await expect(claude.getByRole("combobox", { name: "Claude 默认模型" }).locator("option:checked")).toHaveText("Opus 5.5");
  await expect(claude.getByRole("combobox", { name: "Claude 默认模型" }).locator("option")).not.toContainText(["GPT-6-Astra"]);
  await expect(claude.getByRole("combobox", { name: "Claude 默认思考强度" })).toHaveValue("xhigh");
  await page.locator(".settings-form").screenshot({ path: `/tmp/controller-center-runtime-defaults-${page.viewportSize()!.width}.png` });
  await claude.getByRole("combobox", { name: "Claude 默认思考强度" }).selectOption("max");
  await page.getByRole("button", { name: "保存设置" }).click();
  expect(settingsUpdates).toEqual([{ defaultModel: "gpt-6-astra", defaultEffort: "high", claudeDefaultModel: "opus", claudeDefaultEffort: "max" }]);

  // One machine, one list: the shared Web workspace once, each startup directory with its runtime.
  await openSettings();
  await page.locator(".settings-layout nav").getByRole("button", { name: "工作空间" }).click();
  const machineSelect = page.getByRole("combobox", { name: "管理节点" });
  await expect(machineSelect.locator("option")).toHaveText([`${node.name} · 在线`]);
  const cards = page.locator(".workspace-card");
  await expect(cards).toHaveCount(3);
  await expect(cards.filter({ hasText: "Shared repo" })).toContainText("2 个会话");
  await expect(cards.filter({ hasText: "Shared repo" }).locator(".workspace-runtimes")).toHaveCount(0);
  await expect(cards.filter({ hasText: "Claude start" }).locator(".workspace-runtimes")).toHaveText("Claude");
  await expect(cards.filter({ hasText: "Controller Center" }).locator(".workspace-runtimes")).toHaveText("Codex");
  await page.locator(".workspace-settings").screenshot({ path: `/tmp/controller-center-machine-workspaces-${page.viewportSize()!.width}.png` });
});

test("Claude 节点的新会话使用 Claude 默认模型和思考强度", async ({ page }) => {
  await mockControlCenter(page, { unopenedNode: true });
  const efforts = ["low", "medium", "high", "xhigh", "max"].map((reasoningEffort) => ({ reasoningEffort }));
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, runtime: "claude", models: [
      { id: "default", displayName: "Default (recommended)", isDefault: true, supportedReasoningEfforts: efforts },
      { id: "opus", displayName: "Opus 5.5", isDefault: false, supportedReasoningEfforts: efforts },
    ] }] } });
  });
  await page.route("**/api/settings", async (route) => {
    await route.fulfill({ json: { settings: { defaultModel: "gpt-6-astra", defaultEffort: "high", claudeDefaultModel: "opus", claudeDefaultEffort: "xhigh" } } });
  });
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "开始一个新会话" })).toBeVisible();
  await expect(page.getByRole("combobox", { name: "选择模型" })).toHaveValue("opus");
  await expect(page.getByRole("combobox", { name: "选择思考强度" })).toHaveValue("xhigh");
});

test("节点额度弹窗只在点击时查询并按服务端冷却禁用刷新", async ({ page }, testInfo) => {
  await mockControlCenter(page, { unopenedNode: true });
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, capabilities: ["quota_read_v1"] }] } });
  });
  const requests: Array<{ refresh?: boolean }> = [];
  const report = {
    runtime: "codex",
    account: { type: "chatgpt", email: "dev@example.com", planType: "prolite" },
    rateLimits: {
      ordinaryUsageAllowed: true,
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 },
        secondary: { usedPercent: 92, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 2 * 3600 },
        credits: { hasCredits: false, unlimited: false, balance: "0" },
      },
      rateLimitsByLimitId: null,
    },
  };
  const storedAt = new Date(Date.now() - 20 * 60_000).toISOString();
  const succeededAt = new Date(Date.now() - 3 * 60_000).toISOString();
  const storedReport = { ...report, rateLimits: { ...report.rateLimits, rateLimits: { ...report.rateLimits.rateLimits, secondary: { ...report.rateLimits.rateLimits.secondary, usedPercent: 61 } } } };
  const quota = (overrides: Record<string, unknown>) => ({ quota: {
    nodeId: node.id, runtime: "codex", online: true, supported: true, report, succeededAt,
    attemptedAt: succeededAt, error: null, refreshWaitMs: 0, resetSupported: false, resetting: false,
    reading: false, openWillRead: false, lastReset: null, ...overrides,
  } });
  let releaseRead: () => void = () => {};
  const readHeld = new Promise<void>((resolve) => { releaseRead = resolve; });
  await page.route(`**/api/nodes/${node.id}/quota`, async (route) => {
    if (route.request().method() === "GET") {
      requests.push({});
      const peeks = requests.filter((request) => request.refresh === undefined).length;
      // The first open finds a stale result; the second finds a recent failure.
      await route.fulfill({ json: peeks === 1
        ? quota({ report: storedReport, succeededAt: storedAt, attemptedAt: storedAt, openWillRead: true })
        : quota({ attemptedAt: new Date().toISOString(), error: "Codex 额度查询超时，请稍后重试", refreshWaitMs: 0, report: { ...report, rateLimits: { ...report.rateLimits, rateLimits: { ...report.rateLimits.rateLimits, secondary: { ...report.rateLimits.rateLimits.secondary, usedPercent: 40 } } } } }) });
      return;
    }
    const body = route.request().postDataJSON() as { refresh?: boolean };
    requests.push(body);
    if (!body.refresh) await readHeld;
    await route.fulfill({ json: quota({ refreshWaitMs: 42_000 }) });
  });
  await page.goto("/");
  expect(requests).toHaveLength(0);
  // Narrow layouts open on the selected node's history; switch to the node drawer.
  const switchNode = page.getByRole("button", { name: "切换节点" });
  if (await switchNode.isVisible()) await switchNode.click();
  await page.locator(".node-row").first().hover();
  await page.locator(".node-entry").first().screenshot({ path: `test-results/node-quota-row-${testInfo.project.name}.png` });
  await page.getByRole("button", { name: `查看 ${node.name} 的额度` }).click();
  const dialog = page.getByRole("dialog", { name: /额度/ });
  await expect(dialog).toBeVisible();
  // The stored result shows at once while the stale one is reread.
  await expect(dialog).toContainText("已用 61%");
  await expect(dialog.locator(".node-quota-refreshing")).toHaveText("刷新中");
  await expect(dialog).toContainText("正在刷新额度，下方为上次查询的结果");
  const refresh = dialog.getByRole("button", { name: /刷新/ });
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveText("刷新中…");
  await page.screenshot({ path: `test-results/node-quota-refreshing-${testInfo.project.name}.png` });
  releaseRead();
  await expect(dialog.locator(".node-quota-refreshing")).toHaveCount(0);
  await expect(dialog).toContainText("dev@example.com · prolite");
  await expect(dialog.locator(".node-quota-meter-head strong")).toHaveText(["5 小时", "每周"]);
  await expect(dialog).toContainText("已用 92%");
  await expect(dialog).toContainText("Credits 余额：0");
  await expect(dialog).toContainText("最后有效数据");
  await expect(refresh).toBeDisabled();
  await expect(refresh).toHaveText(/刷新（4\ds）/);
  expect(requests).toEqual([{}, { refresh: false }]);
  await page.screenshot({ path: `test-results/node-quota-${testInfo.project.name}.png` });

  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: `查看 ${node.name} 的额度` }).click();
  await expect(dialog.locator(".node-quota-alert")).toContainText("Codex 额度查询超时");
  await expect(dialog).toContainText("已用 40%");
  await expect(dialog.locator(".node-quota-refreshing")).toHaveCount(0);
  await expect(refresh).toBeEnabled();
  await refresh.click();
  await expect.poll(() => requests).toEqual([{}, { refresh: false }, {}, { refresh: true }]);
});

test("Codex 重置券需选择并确认，默认焦点为不使用", async ({ page }, testInfo) => {
  await mockControlCenter(page, { unopenedNode: true });
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, capabilities: ["quota_read_v1", "quota_reset_v1"] }] } });
  });
  const nowSeconds = Math.floor(Date.now() / 1000);
  const credits = [
    { id: "credit-never", resetType: "codexRateLimits", status: "available", grantedAt: nowSeconds - 86400, expiresAt: null, title: "长期重置券", description: null },
    { id: "credit-soon", resetType: "codexRateLimits", status: "available", grantedAt: nowSeconds - 3600, expiresAt: nowSeconds + 2 * 86400, title: "限时重置券", description: "活动赠送" },
  ];
  const quota = (remaining: typeof credits, lastReset: unknown = null) => ({
    nodeId: node.id, runtime: "codex", online: true, supported: true, resetSupported: true, resetting: false, lastReset,
    report: {
      runtime: "codex",
      account: { type: "chatgpt", email: "dev@example.com", planType: "pro" },
      rateLimits: {
        ordinaryUsageAllowed: true,
        rateLimits: { limitId: "codex", primary: { usedPercent: 97, windowDurationMins: 10080, resetsAt: nowSeconds + 3 * 86400 }, secondary: null },
        rateLimitsByLimitId: null,
        rateLimitResetCredits: { availableCount: remaining.length, credits: remaining },
      },
    },
    succeededAt: new Date().toISOString(), attemptedAt: new Date().toISOString(), error: null, refreshWaitMs: 60_000,
  });
  await page.route(`**/api/nodes/${node.id}/quota`, (route) => route.fulfill({ json: { quota: quota(credits) } }));
  const resets: Array<{ creditId?: string; creditLabel?: string }> = [];
  await page.route(`**/api/nodes/${node.id}/quota/reset`, async (route) => {
    const body = route.request().postDataJSON() as { creditId?: string; creditLabel?: string };
    resets.push(body);
    const finishedAt = new Date().toISOString();
    await route.fulfill({ json: { quota: quota([credits[1]!], {
      creditId: "credit-never", creditLabel: body.creditLabel, requestedAt: finishedAt, finishedAt, outcome: "reset", error: null,
    }) } });
  });

  await page.goto("/");
  const switchNode = page.getByRole("button", { name: "切换节点" });
  if (await switchNode.isVisible()) await switchNode.click();
  await page.getByRole("button", { name: `查看 ${node.name} 的额度` }).click();
  const dialog = page.getByRole("dialog", { name: /额度/ });
  const section = dialog.getByRole("region", { name: /额度重置券/ });
  await expect(section).toContainText("可用 2 张");
  // Soonest to expire first.
  await expect(section.locator(".node-quota-credits strong")).toHaveText(["限时重置券", "长期重置券"]);
  await expect(section).toContainText("永不过期");

  const useNever = section.locator("li", { hasText: "长期重置券" }).getByRole("button", { name: "使用" });
  const confirm = page.getByRole("alertdialog", { name: "确认使用这张重置券？" });
  await useNever.click();
  await expect(confirm).toBeVisible();
  await expect(confirm).toContainText("当前用量：每周 97%");
  await expect(confirm.getByRole("button", { name: "不使用" })).toBeFocused();
  await page.screenshot({ path: `test-results/node-quota-reset-confirm-${testInfo.project.name}.png` });
  await page.keyboard.press("Enter");
  await expect(confirm).toHaveCount(0);
  await useNever.click();
  await page.keyboard.press("Escape");
  await expect(confirm).toHaveCount(0);
  await expect(dialog).toBeVisible();
  expect(resets).toEqual([]);

  await useNever.click();
  await confirm.getByRole("button", { name: "确认使用" }).click();
  await expect(section).toContainText("长期重置券）：已重置额度");
  await expect(section).toContainText("可用 1 张");
  expect(resets).toEqual([{ creditId: "credit-never", creditLabel: "长期重置券" }]);
  await page.screenshot({ path: `test-results/node-quota-reset-done-${testInfo.project.name}.png` });
});

test("重置结果未知时按券是否仍在列表给出提示", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "提示文案与布局无关");
  await mockControlCenter(page, { unopenedNode: true });
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, capabilities: ["quota_read_v1", "quota_reset_v1"] }] } });
  });
  const requestedAt = new Date(Date.now() - 10 * 60_000).toISOString();
  const listed = { id: "credit-a", resetType: "codexRateLimits", status: "available", grantedAt: null, expiresAt: null, title: "保留的券", description: null };
  const quota = (credits: unknown[], succeededAt: string) => ({
    nodeId: node.id, runtime: "codex", online: true, supported: true, resetSupported: true, resetting: false,
    lastReset: { creditId: "credit-a", creditLabel: "保留的券", requestedAt, finishedAt: requestedAt, outcome: null, error: "节点未在 30 秒内返回重置结果，结果未知" },
    report: {
      runtime: "codex",
      account: { type: "chatgpt", planType: "pro" },
      rateLimits: { rateLimits: {}, rateLimitsByLimitId: null, rateLimitResetCredits: { availableCount: credits.length, credits } },
    },
    succeededAt, attemptedAt: succeededAt, error: null, refreshWaitMs: 0,
  });
  let answer = quota([listed], new Date().toISOString());
  await page.route(`**/api/nodes/${node.id}/quota`, (route) => route.fulfill({ json: { quota: answer } }));
  await page.goto("/");
  const open = page.getByRole("button", { name: `查看 ${node.name} 的额度` });
  const section = page.getByRole("region", { name: /额度重置券/ });
  await open.click();
  await expect(section.locator(".node-quota-alert")).toContainText("对同一张券再次使用会沿用原请求");
  await page.keyboard.press("Escape");

  answer = quota([], new Date().toISOString());
  await open.click();
  await expect(section.locator(".node-quota-alert")).toContainText("这张券已不在可用列表中，可能已兑换成功");
  await page.keyboard.press("Escape");

  // Data older than the attempt cannot tell whether the credit was spent.
  answer = quota([], new Date(Date.parse(requestedAt) - 60_000).toISOString());
  await open.click();
  await expect(section.locator(".node-quota-alert")).toContainText("对同一张券再次使用会沿用原请求");
});

test("任务中心可多选或全部清除记录，进行中的任务不可选且不删除会话", async ({ page }, testInfo) => {
  await mockControlCenter(page, { unopenedNode: true, idleConversation: true });
  const entry = (id: string, title: string, status: string, unread: boolean) => ({
    id: `conversation:${id}`, notificationId: null, nodeId: node.id, nodeName: node.name, conversationId: id,
    conversationTitle: title, runId: `${id}-run`, status, progressLabel: null, replyPreview: `${title}的摘要`,
    unread, manualUnread: false, manualUnreadAt: null, attentionAt: now, occurredAt: now,
  });
  const entries = [entry("done", "已完成的任务", "completed", true), entry("broken", "失败的任务", "failed", false), entry("busy", "运行中的任务", "running", false)];
  const cleared = new Set<string>();
  const clearRequests: unknown[] = [];
  const deletedConversations: string[] = [];
  let revision = 20;
  const listed = () => entries.filter((candidate) => !cleared.has(candidate.conversationId));
  const unreadCount = () => listed().filter((candidate) => candidate.unread).length;
  await page.route("**/api/task-center", async (route) => {
    await route.fulfill({ json: { data: listed(), unreadCount: unreadCount(), nodeUnreadCounts: unreadCount() ? { [node.id]: unreadCount() } : {}, revision } });
  });
  await page.route("**/api/task-center/clear", async (route) => {
    const body = route.request().postDataJSON() as { all?: boolean; conversationIds?: string[] };
    clearRequests.push(body);
    const targets = (body.all ? entries.map((candidate) => candidate.conversationId) : body.conversationIds ?? [])
      .filter((id) => entries.find((candidate) => candidate.conversationId === id)?.status !== "running" && !cleared.has(id));
    for (const id of targets) cleared.add(id);
    revision += 1;
    await route.fulfill({ json: { cleared: targets.length, changed: targets.length > 0, conversationId: null, unread: false, unreadAt: null,
      manualUnreadAt: null, unreadCount: unreadCount(), nodeUnreadCounts: unreadCount() ? { [node.id]: unreadCount() } : {}, revision } });
  });
  await page.route("**/api/conversations/*", async (route) => {
    if (route.request().method() === "DELETE") deletedConversations.push(route.request().url());
    await route.fallback();
  });
  const confirms: string[] = [];
  page.on("dialog", (dialog) => { confirms.push(dialog.message()); void dialog.accept(); });

  await page.goto("/");
  const navigation = testInfo.project.name === "desktop" ? page.locator(".node-footer") : page.locator(".mobile-toolbar");
  await navigation.getByRole("button", { name: /消息中心|任务中心/ }).click();
  const tasks = page.getByRole("main", { name: "全局任务中心" });
  await expect(tasks.locator(".task-center-item")).toHaveCount(3);
  await expect(tasks.getByRole("checkbox")).toHaveCount(0);

  await tasks.getByRole("button", { name: "选择", exact: true }).click();
  await expect(tasks.getByRole("checkbox", { name: "选择 运行中的任务" })).toBeDisabled();
  const busyEntry = tasks.locator(".task-center-item").filter({ hasText: "运行中的任务" }).locator(".task-center-open");
  await expect(busyEntry).toHaveAttribute("aria-disabled", "true");
  await busyEntry.click({ force: true });
  await expect(tasks.locator(".task-center-selected-count")).toHaveText("已选 0 项");
  await tasks.locator(".task-center-item").filter({ hasText: "已完成的任务" }).locator(".task-center-open").click();
  await expect(tasks.getByRole("checkbox", { name: "选择 已完成的任务" })).toBeChecked();
  await expect(tasks.locator(".task-center-selected-count")).toHaveText("已选 1 项");
  await page.screenshot({ path: `test-results/task-center-selecting-${testInfo.project.name}.png`, fullPage: true });
  await tasks.getByRole("button", { name: "删除所选" }).click();
  await expect(tasks.locator(".task-center-item")).toHaveCount(2);
  expect(clearRequests).toEqual([{ conversationIds: ["done"] }]);
  expect(confirms[0]).toContain("选中的 1 条任务记录");
  expect(confirms[0]).toContain("不会删除会话");
  await expect(tasks.locator(".task-center-notice")).toHaveText("已清除 1 条任务记录");
  await expect(tasks.getByRole("checkbox")).toHaveCount(0);
  await expect(tasks.locator(".task-center-header-meta")).toHaveText("全部已读");

  await tasks.getByRole("button", { name: "全部清除" }).click();
  await expect(tasks.locator(".task-center-item")).toHaveCount(1);
  await expect(tasks.locator(".task-center-item")).toContainText("运行中的任务");
  expect(clearRequests).toEqual([{ conversationIds: ["done"] }, { all: true }]);
  expect(confirms[1]).toContain("进行中和等待操作的任务会保留");
  await page.screenshot({ path: `test-results/task-center-cleared-${testInfo.project.name}.png`, fullPage: true });
  // Only one entry is left, and it is still running, so nothing more can be cleared.
  await expect(tasks.getByRole("button", { name: "全部清除" })).toBeDisabled();
  expect(deletedConversations).toEqual([]);

  // The panel keeps its state while the conversation view is shown.
  await tasks.getByRole("textbox", { name: "搜索全局任务" }).fill("运行中");
  if (testInfo.project.name === "desktop") await page.locator(".node-card").filter({ hasText: node.name }).click();
  else await page.locator(".mobile-toolbar").getByRole("button", { name: /^节点与会话/u }).click();
  await expect(tasks).toBeHidden();
  await navigation.getByRole("button", { name: /消息中心|任务中心/ }).click();
  await expect(tasks.getByRole("textbox", { name: "搜索全局任务" })).toHaveValue("运行中");
});

test("知识库保存和检索笔记，摘录对话后可回到来源", async ({ page }, testInfo) => {
  const desktop = testInfo.project.name === "desktop";
  test.skip(testInfo.project.name === "tablet", "覆盖桌面分栏和两种手机宽度");
  const [{ default: Fastify }, { ControlDatabase }, { registerKnowledgeRoutes }] = await Promise.all([
    import("fastify"), import("../../control-plane/src/database.js"), import("../../control-plane/src/knowledge.js"),
  ]);
  const database = new ControlDatabase(":memory:", { recoverRuntimeState: false });
  const app = Fastify();
  const releasePin = Promise.withResolvers<void>();
  registerKnowledgeRoutes(app, database);
  try {
    await mockControlCenter(page, { idleConversation: true });
    const source = { id: "knowledge-source", conversationId: conversation.id, runId: null, role: "assistant",
      content: "# 可复用的排查步骤\n\n先检查服务状态。", revision: 1, complete: true, attachmentIds: [],
      createdAt: new Date(Date.parse(now) - 146_500).toISOString(), updatedAt: now };
    let movedToHistory = false;
    const sourceLookups: string[] = [];
    await page.route((url) => url.pathname === `/api/conversations/${conversation.id}`, (route) => {
      const around = new URL(route.request().url()).searchParams.get("aroundMessage");
      if (around) sourceLookups.push(around);
      const messages = around === source.id
        ? [...longConversationHistory.slice(0, 14), source, ...longConversationHistory.slice(14, 45)]
        : movedToHistory ? longConversationHistory.slice(-60) : [source];
      return route.fulfill({ json: {
        conversation, runs: [], attachments: [], approvals: [], messages, messagePage: { hasMore: false, before: null },
      } });
    });
    await page.route("**/api/knowledge/**", async (route) => {
      const request = route.request();
      const { pathname, search } = new URL(request.url());
      if (desktop && request.method() === "PUT" && request.postDataJSON()?.pinned === true) await releasePin.promise;
      const response = await app.inject({
        method: request.method() as "GET" | "POST" | "PUT" | "DELETE", url: pathname + search,
        payload: request.postData() ?? undefined, headers: { "Content-Type": request.headers()["content-type"] },
      });
      await route.fulfill({ status: response.statusCode, body: response.body, contentType: "application/json" });
    });
    await page.goto("/");
    const openLibrary = page.locator(desktop ? ".node-footer" : ".mobile-toolbar").getByRole("button", { name: "知识库" });
    const library = page.getByRole("main", { name: "知识库" });
    const reader = library.getByRole("region", { name: "笔记内容" });
    await openLibrary.click();
    await expect(library.getByText("还没有笔记")).toBeVisible();
    await library.getByRole("button", { name: "新建笔记" }).click();
    const editor = page.getByRole("dialog", { name: "新建笔记" });
    const body = `${"前面的记录。".repeat(42)}\n\n正文含中文检索词和 \`systemctl status\`。`;
    await editor.getByLabel("标题").fill("排查记录");
    await editor.getByLabel("标签").fill("维护，笔记");
    await editor.getByLabel("正文（Markdown）").fill(body);
    await editor.getByRole("button", { name: "保存笔记" }).click();
    await expect(editor.getByRole("alert")).toHaveText("标签之间请用空格分隔。");
    await editor.getByLabel("标签").fill("维护  笔记　排查");
    await expect(editor.getByRole("status")).toHaveText("草稿已保留在此设备");
    await page.reload();
    await openLibrary.click();
    await library.getByRole("button", { name: "本机草稿（1）" }).click();
    await library.getByRole("button", { name: /排查记录/u }).click();
    await expect(editor.getByLabel("正文（Markdown）")).toHaveValue(body);
    await expect(editor.getByLabel("标签")).toHaveValue("维护  笔记　排查");
    await editor.getByRole("button", { name: "预览" }).click();
    await expect(editor.locator("code")).toHaveText("systemctl status");
    await editor.getByRole("button", { name: "保存笔记" }).click();
    await expect(reader.getByRole("heading", { name: "排查记录" })).toBeVisible();
    for (const tag of ["维护", "笔记", "排查"]) await expect(reader.getByRole("button", { name: tag, exact: true })).toBeVisible();
    const search = library.getByRole("searchbox", { name: "搜索知识库" });
    await reader.getByRole("button", { name: "置顶", exact: true }).click();
    if (desktop) {
      const otherQuery = "搜索期间不存在的关键词";
      await search.fill(otherQuery);
      await expect(library.getByText("没有匹配的笔记")).toBeVisible();
      const refresh = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/knowledge/notes/search", { timeout: 5_000 });
      releasePin.resolve();
      expect((await refresh).postDataJSON().query).toBe(otherQuery);
      await expect(library.getByText("没有匹配的笔记")).toBeVisible();
    }
    await expect(reader.getByRole("button", { name: "取消置顶" })).toBeVisible();

    const download = page.waitForEvent("download");
    await reader.getByRole("button", { name: "导出 Markdown" }).click();
    expect((await download).suggestedFilename()).toBe("排查记录.md");

    await library.getByRole("button", { name: "返回笔记列表" }).click();
    await search.fill("不存在的关键词");
    await expect(library.getByText("没有匹配的笔记")).toBeVisible();
    await search.fill("中文检索词 status");
    await expect(library.locator("mark").filter({ hasText: "中文检索词" })).toBeVisible();
    await expect(library.locator("mark").filter({ hasText: "status" })).toBeVisible();
    await library.getByRole("combobox", { name: "按标签筛选" }).selectOption("维护");
    await library.getByRole("button", { name: /排查记录/u }).click();
    await expect(reader.getByRole("heading", { name: "排查记录" })).toBeVisible();
    await reader.getByRole("button", { name: "编辑", exact: true }).click();
    const edit = page.getByRole("dialog", { name: "编辑笔记" });
    await expect(edit.getByLabel("标签")).toHaveValue("维护 笔记 排查");
    await edit.getByLabel("标题").fill("更新后的排查记录");
    await page.keyboard.press("Escape");
    await expect(edit).toHaveCount(0);
    await reader.getByRole("button", { name: "编辑", exact: true }).click();
    await expect(edit.getByLabel("标题")).toHaveValue("更新后的排查记录");
    await edit.getByRole("button", { name: "保存笔记" }).click();
    await expect(reader.getByRole("heading", { name: "更新后的排查记录" })).toBeVisible();
    await reader.getByRole("button", { name: "删除", exact: true }).click();
    await page.getByRole("button", { name: "确认删除", exact: true }).click();
    await expect(library.getByRole("button", { name: /更新后的排查记录/u })).toHaveCount(0);
    await search.fill("");
    await library.getByRole("combobox", { name: "按标签筛选" }).selectOption("");
    await library.getByRole("button", { name: "返回对话", exact: true }).click();

    const answer = page.locator(".timeline-agent").first();
    if (desktop) await answer.hover();
    await answer.getByRole("button", { name: "保存到知识库" }).click();
    const capture = page.getByRole("dialog", { name: "保存到知识库" });
    await expect(capture.getByLabel("正文（Markdown）")).toHaveValue(source.content);
    await capture.getByLabel("标题").fill("对话摘录");
    if (desktop) await page.keyboard.press("Escape");
    else await page.evaluate(() => history.back());
    await expect(capture).toHaveCount(0);
    if (desktop) await answer.hover();
    await answer.getByRole("button", { name: "保存到知识库" }).click();
    await expect(capture.getByLabel("标题")).toHaveValue("对话摘录");
    await capture.getByRole("button", { name: "保存笔记" }).click();
    await expect(page.getByText("已保存到知识库", { exact: true })).toBeVisible();
    movedToHistory = true;
    await openLibrary.click();
    await library.getByRole("button", { name: /对话摘录/u }).click();
    await expect(reader.getByRole("heading", { name: "可复用的排查步骤" })).toBeVisible();
    await reader.getByRole("button", { name: /原对话/u }).click();
    await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
    const highlightedSource = page.locator(".user-dialogue-highlight").getByRole("heading", { name: "可复用的排查步骤" });
    await expect(highlightedSource).toBeInViewport();
    expect(sourceLookups).toEqual([source.id]);
    if (!desktop) {
      await page.evaluate(() => history.back());
      await expect(reader.getByRole("heading", { name: "对话摘录" })).toBeVisible();
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  } finally {
    releasePin.resolve();
    await app.close();
    database.close();
  }
});

test("节点终端菜单等待鼠标停留，滑过或滚动列表时保持收起", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== "desktop", "悬停交互在桌面验证");
  await mockControlCenter(page);
  const otherNodes = Array.from({ length: 20 }, (_, index) => ({
    ...node, id: `other-node-${index}`, name: `其他节点 ${index}`,
  }));
  await page.route("**/api/nodes", (route) => route.fulfill({ json: { data: [node, ...otherNodes] } }));
  await page.route(`**/api/node-tools/nodes/${node.id}/info`, (route) => {
    return route.fulfill({ json: { online: true, terminal: true, files: true } });
  });
  await page.goto("/");
  const list = page.locator(".node-list");
  const tools = list.getByRole("group", { name: "节点工具" });
  const terminal = tools.getByRole("button", { name: "终端操作" });
  const files = tools.getByRole("button", { name: "节点文件" });
  const menu = page.getByRole("group", { name: "终端操作菜单" });
  await expect(terminal).toBeEnabled();
  await page.clock.install();
  await page.clock.pauseAt(new Date());

  await terminal.hover();
  await page.clock.runFor(100);
  await expect(menu).toHaveCount(0);
  await files.hover();
  await page.clock.runFor(350);
  await expect(menu).toHaveCount(0);

  await terminal.hover();
  await list.evaluate((element) => new Promise<void>((resolve) => {
    element.addEventListener("scroll", () => resolve(), { once: true });
    element.scrollTop += 8;
  }));
  expect(await terminal.evaluate((button) => button.matches(":hover"))).toBe(true);
  await page.clock.runFor(350);
  await expect(menu).toHaveCount(0);

  await files.hover();
  await terminal.hover();
  await page.clock.runFor(300);
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
  await terminal.click();
  await expect(menu).toBeVisible();
  await page.keyboard.press("Escape");
  await terminal.press("ArrowDown");
  await expect(menu).toBeFocused();
});

test("节点终端和节点文件按当前会话或新会话所选的工作空间打开", async ({ page }) => {
  test.skip(test.info().project.name !== "desktop", "桌面节点菜单的工作空间选择");
  await mockControlCenter(page);
  const project = { ...node.workspaces[0], id: "qa-project", name: "项目 A", path: "/workspace/project-a", isDefault: false };
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, workspaces: [...node.workspaces, project], capabilities: ["terminal_pty_v1", "terminal_workspace_v1"] }] } });
  });
  await page.route(`**/api/node-tools/nodes/${node.id}/info`, async (route) => {
    await route.fulfill({ json: { online: true, terminal: true, files: true, terminalWorkspace: true } });
  });
  await page.addInitScript(() => {
    const opened: string[] = [];
    (window as Window & { openedUrls?: string[] }).openedUrls = opened;
    window.open = (url?: string | URL) => { opened.push(String(url)); return null; };
  });
  const openedUrls = () => page.evaluate(() => (window as Window & { openedUrls?: string[] }).openedUrls ?? []);
  await page.goto("/");
  const header = page.locator(".chat-header");
  await expect(header.locator(".chat-title")).toHaveText(conversation.title);
  await expect(header.locator(".chat-header-node")).toContainText(node.name);
  await expect(header.getByRole("button", { name: "终端", exact: true })).toHaveCount(0);
  const nodeTools = page.locator(".node-tool-buttons");
  const terminalActions = nodeTools.getByRole("button", { name: "终端操作" });
  const newTerminal = page.getByRole("button", { name: "新开终端（全屏）" });
  await expect(nodeTools).toContainText("终端将在“Controller Center”中打开");
  await terminalActions.hover();
  await newTerminal.click();
  expect(await openedUrls()).toEqual([`/nodes/${node.id}/terminal?workspace=qa-workspace`]);
  await nodeTools.getByRole("button", { name: "节点文件" }).click();
  expect((await openedUrls())[1]).toBe(`/nodes/${node.id}/files?workspace=qa-workspace`);
  await page.screenshot({ path: "test-results/chat-header-desktop.png" });

  // A draft follows the workspace picked in the composer.
  await page.locator(".conversations-pane").getByRole("button", { name: "新建会话" }).click();
  await expect(header.locator(".chat-title")).toHaveText("新会话");
  await page.getByRole("combobox", { name: "选择工作空间" }).selectOption("qa-project");
  await expect(header.locator(".chat-header-workspace")).toHaveText(/项目 A/u);
  await expect(nodeTools).toContainText("终端将在“项目 A”中打开");
  await terminalActions.click();
  await newTerminal.click();
  expect((await openedUrls())[2]).toBe(`/nodes/${node.id}/terminal?workspace=qa-project`);
  await nodeTools.getByRole("button", { name: "节点文件" }).click();
  expect((await openedUrls())[3]).toBe(`/nodes/${node.id}/files?workspace=qa-project`);
});

test("对话终端跟随对话，节点历史终端打开原对话", async ({ page }, testInfo) => {
  const desktop = testInfo.project.name === "desktop";
  test.skip(!desktop && testInfo.project.name !== "mobile", "覆盖鼠标悬停和手机点击");
  await mockControlCenter(page, { idleConversation: true });
  const second = { ...conversation, id: "qa-other-conversation", title: "另一个对话", latestRunStatus: null };
  const saved = { id: "c3e01a72-7a2e-4cb7-bcd6-92fe83531105", conversationId: conversation.id, conversationTitle: conversation.title,
    createdAt: Date.parse(now), user: "tester", cwd: "/workspace/controller-center", workspaceId: conversation.workspaceId, status: "detached" };
  const endpoint = `/api/node-tools/nodes/${node.id}/terminal-sessions`;
  const requests: Array<{ conversationId: string; workspaceId: string }> = [];
  const exitReplies: Array<() => void> = [];
  const nativeDialogs: string[] = [];
  const terminalInput: string[] = [];
  page.on("dialog", (dialog) => { nativeDialogs.push(dialog.type()); void dialog.dismiss(); });
  await page.route("**/api/nodes", (route) => route.fulfill({ json: { data: [{ ...node, capabilities: ["terminal_pty_v1", "terminal_workspace_v1", "terminal_sessions_v1"] }] } }));
  await page.route((url) => url.pathname === "/api/conversations", (route) => route.fulfill({ json: { data: [conversation, second] } }));
  await page.route((url) => url.pathname === `/api/conversations/${second.id}`, (route) => route.fulfill({ json: {
    conversation: second, messages: [], runs: [], approvals: [], attachments: [], messagePage: { hasMore: false, before: null },
  } }));
  await page.route(`**/api/node-tools/nodes/${node.id}/info`, (route) => route.fulfill({ json: { online: true, terminal: true, terminalSessions: true, files: true } }));
  await page.route(`**${endpoint}`, (route) => {
    if (route.request().method() !== "POST") return route.fulfill({ json: { sessions: requests.length ? [saved] : [] } });
    requests.push(route.request().postDataJSON());
    return route.fulfill({ json: { session: saved } });
  });
  await page.routeWebSocket(`**${endpoint}/${saved.id}/connect`, (socket) => {
    socket.onMessage((raw) => {
      const { action, data } = JSON.parse(String(raw));
      if (action === "input") terminalInput.push(data);
      if (action === "close") {
        exitReplies.push(() => socket.send(JSON.stringify({ action: "terminal.session.exit", id: saved.id, reason: "终端已结束" })));
        return;
      }
      if (action !== "attach") return;
      const address = { id: saved.id, attachmentId: "test-attachment" };
      socket.send(JSON.stringify({ action: "terminal.session.screen", ...address, cols: 80, rows: 24 }));
      socket.send(JSON.stringify({ action: "terminal.session.attached", ...address }));
    });
    socket.send(JSON.stringify({ action: "terminal.session.connected", session: saved }));
  });
  await page.goto("/");
  const header = page.locator(desktop ? ".chat-header" : ".mobile-chat-topbar");
  const pane = page.getByRole("region", { name: "对话终端" });
  const title = desktop ? header.locator(".chat-title") : header.locator("div > strong");
  const select = async (name: string) => {
    if (!desktop) await header.getByRole("button", { name: "打开历史会话" }).click();
    await page.locator(".conversation-card").filter({ hasText: name }).click();
    await expect(title).toHaveText(name);
  };

  await header.getByRole("button", { name: "终端", exact: true }).click();
  await expect(pane.getByRole("status")).toHaveText("已连接");
  const shellInput = pane.locator(".xterm-helper-textarea");
  await shellInput.press(",");
  await expect.poll(() => terminalInput.join("")).toBe(",");
  await expect(shellInput).toBeFocused();
  expect(requests[0]).toMatchObject({ conversationId: conversation.id, workspaceId: conversation.workspaceId });
  let placement = await pane.boundingBox();
  if (desktop) {
    const bar = (await pane.locator(".node-terminal-identity").boundingBox())!;
    await page.mouse.move(bar.x + 50, bar.y + 14); await page.mouse.down(); await page.mouse.move(bar.x + 100, bar.y + 44); await page.mouse.up();
    expect((await pane.boundingBox())!.x).toBeGreaterThan(placement!.x + 30);
    const corner = (await pane.locator('[data-edge="se"]').boundingBox())!;
    await page.mouse.move(corner.x + 6, corner.y + 6); await page.mouse.down(); await page.mouse.move(corner.x + 36, corner.y + 26); await page.mouse.up();
    expect((await pane.boundingBox())!.width).toBeGreaterThan(placement!.width + 15);
    placement = await pane.boundingBox();
  }
  await select(second.title);
  await expect(pane).toHaveCount(0);
  await select(conversation.title);
  await expect(pane.getByRole("status")).toHaveText("已连接");
  expect(await pane.boundingBox()).toEqual(placement);
  expect(requests).toHaveLength(1);
  if (desktop) await pane.getByRole("button", { name: "收起终端" }).click();
  else await page.evaluate(() => history.back());
  await expect(pane).toHaveCount(0);
  await select(second.title);
  const beforeJump = requests.length;
  if (!desktop) await header.getByRole("button", { name: "打开节点列表" }).click();
  const actions = page.getByRole("button", { name: "终端操作" });
  if (desktop) await actions.hover(); else await actions.tap();
  const menu = page.getByRole("group", { name: "终端操作菜单" });
  await menu.getByRole("button", { name: new RegExp(conversation.title, "u") }).click();
  await expect(title).toHaveText(conversation.title);
  await expect(pane.getByRole("status")).toHaveText("已连接");
  expect(requests).toHaveLength(beforeJump);

  const end = pane.getByRole("button", { name: "结束终端", exact: true });
  const confirm = page.getByRole("dialog", { name: "结束对话终端？" });
  await end.click();
  await expect(confirm).toBeVisible();
  await confirm.getByRole("button", { name: "取消", exact: true }).click();
  await expect(pane.getByRole("status")).toHaveText("已连接");
  expect(exitReplies).toHaveLength(0);
  await end.click();
  await confirm.getByRole("button", { name: "确认结束", exact: true }).click();
  await expect.poll(() => exitReplies.length).toBe(1);
  await expect(pane).toBeVisible();
  exitReplies[0]!();
  await expect(pane).toHaveCount(0);
  await expect(header.getByRole("button", { name: "终端", exact: true })).toHaveAttribute("aria-expanded", "false");
  expect(nativeDialogs).toEqual([]);
});

test("手机返回手势逐层关闭侧栏、弹窗和浮层，全部关闭后才离开页面", async ({ page }, testInfo) => {
  const desktop = testInfo.project.name === "desktop";
  await mockControlCenter(page);
  await page.route("**/api/nodes", async (route) => {
    await route.fulfill({ json: { data: [{ ...node, capabilities: ["quota_read_v1"] }] } });
  });
  await page.route(`**/api/nodes/${node.id}/quota`, async (route) => {
    await route.fulfill({ json: { quota: {
      nodeId: node.id, runtime: "codex", online: true, supported: true, report: null, succeededAt: null, attemptedAt: null,
      error: null, refreshWaitMs: 0, resetSupported: false, resetting: false, reading: false, openWillRead: false, lastReset: null,
    } } });
  });
  await page.goto("/");
  const app = page.locator(".layout");
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  const marked = () => page.evaluate(() => Boolean((history.state as Record<string, unknown> | null)?.controllerCenterBackLayer));

  if (desktop) {
    // Wide layouts keep the browser's own back behaviour.
    const length = await page.evaluate(() => history.length);
    await page.locator(".node-footer").getByRole("button", { name: "设置" }).click();
    await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
    await page.waitForTimeout(100);
    expect(await page.evaluate(() => history.length)).toBe(length);
    expect(await marked()).toBe(false);
    return;
  }

  const back = async () => {
    await page.goBack();
    await expect(app).toBeVisible();
  };
  const historyPane = page.locator(".conversations-pane");
  const nodesPane = page.locator(".nodes-pane");
  const toolbar = page.locator(".mobile-toolbar");
  await expect(historyPane).toBeHidden();
  // The exit guard keeps one entry even with nothing open.
  await expect.poll(marked).toBe(true);

  // History drawer.
  await page.getByRole("button", { name: "打开历史会话" }).click();
  await expect(historyPane).toBeVisible();
  await back();
  await expect(historyPane).toBeHidden();
  await expect(page.locator(".mobile-chat-topbar")).toBeVisible();

  // Node drawer, then the quota dialog opened from it: one layer per back.
  await page.getByRole("button", { name: "打开节点列表" }).click();
  await expect(nodesPane).toBeVisible();
  await page.getByRole("button", { name: `查看 ${node.name} 的额度` }).click();
  const quota = page.getByRole("dialog", { name: /额度/ });
  await expect(quota).toBeVisible();
  await back();
  await expect(quota).toHaveCount(0);
  await expect(nodesPane).toBeVisible();
  await back();
  await expect(nodesPane).toBeHidden();

  // Conversation menu inside the history drawer.
  await page.getByRole("button", { name: "打开历史会话" }).click();
  await historyPane.getByRole("button", { name: `会话操作 ${conversation.title}`, exact: true }).click();
  const menu = page.getByRole("menu", { name: `${conversation.title} 的操作` });
  await expect(menu).toBeVisible();
  await back();
  await expect(menu).toHaveCount(0);
  await expect(historyPane).toBeVisible();
  await back();
  await expect(historyPane).toBeHidden();

  // Files side panel of the conversation.
  await page.getByRole("button", { name: /^打开本会话文件/u }).click();
  await expect(page.locator(".conversation-files-panel")).toBeVisible();
  await back();
  await expect(page.locator(".conversation-files-panel")).toHaveCount(0);

  // Full-screen overlays.
  await toolbar.getByRole("button", { name: "设置" }).click();
  await expect(page.getByRole("dialog", { name: "设置" })).toBeVisible();
  await back();
  await expect(page.getByRole("dialog", { name: "设置" })).toHaveCount(0);
  await toolbar.getByRole("button", { name: "快速切换" }).click();
  await expect(page.getByRole("dialog", { name: "快速切换" })).toBeVisible();
  await back();
  await expect(page.getByRole("dialog", { name: "快速切换" })).toHaveCount(0);

  // A task opened from the message tab goes back there, then to the node tab.
  const tasks = page.getByRole("main", { name: "全局任务中心" });
  await toolbar.getByRole("button", { name: "消息中心" }).click();
  await expect(tasks).toBeVisible();
  // Back leaves the selection mode before anything else.
  await tasks.getByRole("button", { name: "选择", exact: true }).click();
  await expect(tasks.getByRole("checkbox").first()).toBeVisible();
  await back();
  await expect(tasks.getByRole("checkbox")).toHaveCount(0);
  await expect(tasks).toBeVisible();
  await tasks.locator(".task-center-item").filter({ hasText: conversation.title }).locator(".task-center-open").click();
  await expect(tasks).toBeHidden();
  await expect(page.locator(".mobile-chat-topbar")).toBeVisible();
  await back();
  await expect(tasks).toBeVisible();
  await back();
  await expect(tasks).toBeHidden();
  await expect(toolbar.getByRole("button", { name: /^节点与会话/u })).toHaveAttribute("aria-current", "page");
  await expect(page.locator(".mobile-chat-topbar")).toBeVisible();

  // Nothing is open any more: the first back only warns, a second one leaves.
  await back();
  await expect(page.locator(".back-exit-toast")).toHaveText("再按一次返回将离开控制中心");
  await page.screenshot({ path: `test-results/back-exit-toast-${testInfo.project.name}.png` });
  await page.goBack();
  await expect.poll(() => page.url()).not.toContain("127.0.0.1");
});

test("手机上离开提示过期后，返回仍然只提示不离开", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop", "只在手机布局生效");
  await mockControlCenter(page);
  await page.goto("/");
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  const toast = page.locator(".back-exit-toast");
  await page.goBack();
  await expect(toast).toBeVisible();
  await expect(toast).toBeHidden({ timeout: 4000 });
  // The guard is back after the warning expires.
  await expect.poll(() => page.evaluate(() => Boolean((history.state as Record<string, unknown> | null)?.controllerCenterBackLayer))).toBe(true);
  await page.goBack();
  await expect(toast).toBeVisible();
  await expect(page.locator(".layout")).toBeVisible();
});

test("手机上用界面按钮关闭侧栏后不会残留返回记录", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name === "desktop", "只在手机布局生效");
  await mockControlCenter(page);
  await page.goto("/");
  await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);
  const marked = () => page.evaluate(() => Boolean((history.state as Record<string, unknown> | null)?.controllerCenterBackLayer));
  const length = await page.evaluate(() => history.length);
  for (let round = 0; round < 3; round += 1) {
    await page.getByRole("button", { name: "打开历史会话" }).click();
    await expect(page.locator(".conversations-pane")).toBeVisible();
    // Tap the strip of backdrop the drawer leaves uncovered, as a person would.
    const viewport = page.viewportSize()!;
    await page.getByRole("button", { name: "关闭历史会话" }).click({ position: { x: viewport.width - 12, y: Math.round(viewport.height / 2) } });
    await expect(page.locator(".conversations-pane")).toBeHidden();
    await expect.poll(marked).toBe(true);
  }
  // The entry was there before the drawer opened, so nothing piled up.
  expect(await page.evaluate(() => history.length)).toBe(length);
  await page.goBack();
  await expect(page.locator(".back-exit-toast")).toBeVisible();
  await page.goBack();
  await expect.poll(() => page.url()).not.toContain("127.0.0.1");
});

test("状态提示：上下文将满、等待审批、可升级、额度预警和连接不稳定", async ({ page }, testInfo) => {
  // Shared fixtures are restored afterwards; tests in one worker run one at a time.
  const savedUsage = conversation.tokenUsage;
  const savedRunStatus = run.status;
  const savedLatest = conversation.latestRunStatus;
  try {
    // 330K of a 400K window is 83%, past the 80% mark.
    conversation.tokenUsage = { ...savedUsage, contextTokens: 330_000 };
    run.status = "waiting_approval";
    conversation.latestRunStatus = "waiting_approval";
    const emitUpdate = await mockUiStream(page);
    await mockControlCenter(page);
    let connectedAt = new Date(Date.now() - 8 * 60_000).toISOString();
    await page.route("**/api/nodes", async (route) => {
      await route.fulfill({ json: { data: [{ ...node, agentVersion: "0.3.26", capabilities: ["quota_read_v1"], connectedAt }] } });
    });
    const usedPercent = 92;
    await page.route(`**/api/nodes/${node.id}/quota`, async (route) => {
      await route.fulfill({ json: { quota: {
        nodeId: node.id, runtime: "codex", online: true, supported: true,
        report: { runtime: "codex", account: { type: "chatgpt", planType: "pro" }, rateLimits: { rateLimits: {
          limitId: "codex",
          primary: { usedPercent: 40, windowDurationMins: 10080, resetsAt: Math.floor(Date.now() / 1000) + 3 * 86400 },
          secondary: { usedPercent, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 2 * 3600 },
        } } },
        succeededAt: new Date().toISOString(), attemptedAt: new Date().toISOString(), error: null, refreshWaitMs: 60_000,
        resetSupported: false, resetting: false, reading: false, openWillRead: false, lastReset: null,
      } } });
    });
    await page.goto("/");
    await expect(page.locator(".chat-title strong")).toHaveText(conversation.title);

    // Context: graded against the auto-compaction estimate, with the compact button recommended.
    const usage = page.locator(".composer .context-usage");
    await expect(usage).toHaveClass(/context-critical/u);
    await expect(usage.locator("em")).toHaveText("将满");
    // A plain bar: filled to the share of the window, with no extra marks on it.
    await expect(usage.locator(".context-meter b")).toHaveAttribute("style", /width: 83%/u);
    await expect(usage.locator(".context-meter > *")).toHaveCount(1);
    await expect(usage).toHaveAttribute("title", /330,000 \/ 400,000 Token\n占用 60% 起提示偏高，80% 起提示将满并建议压缩/u);
    await expect(page.getByRole("button", { name: "压缩", exact: true })).toHaveClass(/recommended/u);

    // Waiting for approval stands out in amber.
    await expect(page.locator(".run-float")).toHaveClass(/run-float-attention/u);
    if (testInfo.project.name === "desktop") {
      await expect(page.locator(".conversation-card").first()).toHaveClass(/needs-attention/u);
      await expect(page.locator(".conversation-card .status-attention")).toHaveCount(1);
    }
    await page.screenshot({ path: `test-results/status-hints-chat-${testInfo.project.name}.png` });

    if (testInfo.project.name !== "desktop") {
      await page.getByRole("button", { name: "打开节点列表" }).click();
    }
    // An older Agent than the one this Web build packages.
    const upgrade = page.getByRole("img", { name: "可升级" });
    await expect(upgrade).toBeVisible();
    await expect(upgrade).toHaveAttribute("title", /可升级：Agent v0\.3\.26 → v0\.3\.\d+/u);
    // The badges never squeeze the node name away.
    expect((await page.locator(".node-card .node-title strong").first().boundingBox())!.width).toBeGreaterThan(30);

    // Quota: nothing until this browser has seen a result, then the gauge stays red after a reload.
    const gauge = page.getByRole("button", { name: `查看 ${node.name} 的额度` });
    await expect(gauge).not.toHaveClass(/quota-critical/u);
    await gauge.click();
    await expect(page.getByRole("dialog", { name: /额度/ })).toContainText("已用 92%");
    await page.keyboard.press("Escape");
    await expect(gauge).toHaveClass(/quota-critical/u);
    await expect(gauge).toHaveAttribute("title", /额度即将用尽：5 小时已用 92%/u);

    // Three connection starts within ten minutes mark the node unstable.
    const presence = page.locator(".node-card .presence");
    await expect(presence).not.toHaveClass(/unstable/u);
    for (const minutesAgo of [4, 1]) {
      connectedAt = new Date(Date.now() - minutesAgo * 60_000).toISOString();
      await emitUpdate("node.updated", node.id);
      await expect.poll(async () => (await page.locator(".node-card").first().getAttribute("class")) !== null).toBe(true);
      await page.waitForTimeout(400);
    }
    await expect(presence).toHaveClass(/unstable/u);
    await expect(presence).toHaveAttribute("title", "连接不稳定：10 分钟内重连 2 次");
    await expect(page.locator(".node-unstable-badge")).toHaveText("不稳定");
    await page.screenshot({ path: `test-results/status-hints-nodes-${testInfo.project.name}.png` });

    // The quota hint survives a reload without asking the server again.
    await page.reload();
    if (testInfo.project.name !== "desktop") await page.getByRole("button", { name: "打开节点列表" }).click();
    await expect(page.getByRole("button", { name: `查看 ${node.name} 的额度` })).toHaveClass(/quota-critical/u);
  } finally {
    conversation.tokenUsage = savedUsage;
    run.status = savedRunStatus;
    conversation.latestRunStatus = savedLatest;
  }
});
