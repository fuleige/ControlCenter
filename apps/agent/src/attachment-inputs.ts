import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, type Dirent } from "node:fs";
import path from "node:path";
import type { AttachmentDescriptor } from "@controller-center/protocol";

type AttachmentInput =
  | { type: "text"; text: string; text_elements: never[] }
  | { type: "localImage" | "localAudio"; path: string };

type AttachmentResponse = Pick<Response, "ok" | "status" | "arrayBuffer">;
type DownloadAttachment = (attachment: AttachmentDescriptor, signal: AbortSignal) => Promise<AttachmentResponse>;

function hash(content: Buffer): string {
  return createHash("sha256").update(content).digest("hex");
}

export function cleanupAttachmentCache(directory: string, retentionDays: number): void {
  const cutoff = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[agent] unable to list attachment cache", error);
    return;
  }

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const filePath = path.join(directory, entry.name);
    try {
      if (statSync(filePath).mtimeMs < cutoff) unlinkSync(filePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("[agent] unable to clean attachment cache", error);
    }
  }
}

async function cacheAttachment(directory: string, attachment: AttachmentDescriptor, download: DownloadAttachment, signal: AbortSignal): Promise<string> {
  const safeName = path.basename(attachment.name).replace(/[^\p{L}\p{N}._ -]+/gu, "_").slice(0, 120) || "attachment";
  const filePath = path.join(directory, `${attachment.id}-${safeName}`);
  if (existsSync(filePath)) {
    const cached = readFileSync(filePath);
    if (cached.length === attachment.size && hash(cached) === attachment.sha256) return filePath;
  }

  const response = await download(attachment, signal);
  if (!response.ok) throw new Error(`无法下载附件 ${attachment.name} (${response.status})`);
  const content = Buffer.from(await response.arrayBuffer());
  if (content.length !== attachment.size) throw new Error(`附件大小校验失败：${attachment.name}`);
  if (hash(content) !== attachment.sha256) throw new Error(`附件哈希校验失败：${attachment.name}`);
  const temporaryPath = `${filePath}.tmp-${process.pid}`;
  writeFileSync(temporaryPath, content, { mode: 0o600 });
  renameSync(temporaryPath, filePath);
  return filePath;
}

function attachmentReference(attachment: AttachmentDescriptor, filePath: string): string {
  return `- ${JSON.stringify(attachment.name)} → ${JSON.stringify(filePath)}`;
}

export async function prepareAttachmentInputs(
  directory: string,
  download: DownloadAttachment,
  attachments: AttachmentDescriptor[] = [],
  previousAttachments: AttachmentDescriptor[] = [],
): Promise<AttachmentInput[]> {
  if (attachments.length === 0 && previousAttachments.length === 0) return [];
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const inputs: AttachmentInput[] = [];
  const currentReferences: string[] = [];
  for (const attachment of attachments) {
    const filePath = await cacheAttachment(directory, attachment, download, AbortSignal.timeout(30_000));
    if (attachment.mediaType.startsWith("image/")) inputs.push({ type: "localImage", path: filePath });
    else if (attachment.mediaType.startsWith("audio/")) inputs.push({ type: "localAudio", path: filePath });
    else currentReferences.push(attachmentReference(attachment, filePath));
  }
  // Codex's mention input selects tools and connectors. Local file paths belong in the message text.
  if (currentReferences.length) {
    inputs.push({ type: "text", text: `用户随本轮消息附上了以下文件。请按任务需要读取节点上的对应路径。\n${currentReferences.join("\n")}`, text_elements: [] });
  }

  const previousReferences: string[] = [];
  const unavailable: string[] = [];
  const refillSignal = AbortSignal.timeout(8_000);
  for (const attachment of previousAttachments) {
    try {
      const filePath = await cacheAttachment(directory, attachment, download, refillSignal);
      previousReferences.push(attachmentReference(attachment, filePath));
    } catch {
      // A missing earlier file should not stop an unrelated follow-up turn.
      unavailable.push(JSON.stringify(attachment.name));
    }
  }
  if (previousReferences.length || unavailable.length) {
    const lines = [];
    if (previousReferences.length) lines.push("同一会话之前上传的附件。需要时可读取以下节点路径。", ...previousReferences);
    if (unavailable.length) lines.push(`本轮暂时无法取回的历史附件：${unavailable.join("、")}。`);
    inputs.push({ type: "text", text: lines.join("\n"), text_elements: [] });
  }
  return inputs;
}
