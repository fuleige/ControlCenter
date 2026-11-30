import { useEffect, useId, useRef, useState } from "react";
import { ApiError, fetchChatAttachmentContent, formatErrorMessage } from "./api";
import { BackLayer, useBackLayer } from "./back-navigation";
import { sizeText, ToolIcon } from "./node-tools-ui";
import type { AttachmentRecord, NodeRecord } from "./types";

const imageTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/bmp", "image/x-icon", "image/vnd.microsoft.icon"]);
const textTypes = new Set(["application/json", "application/xml", "application/yaml", "application/toml", "application/javascript"]);
const textExtensions = /\.(?:txt|log|md|markdown|csv|tsv|json|jsonl|yaml|yml|toml|xml)$/iu;
const textPreviewBytes = 128 * 1024;

interface PreviewContent { url: string; text?: string; truncated?: boolean }

function expiryLabel(expiresAt: string, expired: boolean): string {
  const remaining = Date.parse(expiresAt) - Date.now();
  if (expired || remaining <= 0) return "网页附件已过期";
  const hours = Math.floor(remaining / (60 * 60 * 1000));
  if (hours < 1) return "网页附件将在 1 小时内过期";
  const days = Math.floor(hours / 24);
  const hoursInDay = hours % 24;
  const duration = [days && `${days} 天`, hoursInDay && `${hoursInDay} 小时`].filter(Boolean).join(" ");
  return `网页附件 ${duration}后过期`;
}

function AttachmentCachePath({ attachment, runtime }: { attachment: AttachmentRecord; runtime: NodeRecord["runtime"] }) {
  const pathInput = useRef<HTMLInputElement>(null);
  const pathLabelId = useId();
  const [copyStatus, setCopyStatus] = useState("");
  // Use the same filename convention as the installed Agent. The API already returns a basename.
  const safeName = attachment.name.replace(/[^\p{L}\p{N}._ -]+/gu, "_").slice(0, 120) || "attachment";
  const directory = runtime === "claude" ? "runtimes/claude/attachments" : "attachments";
  const cachePath = `~/.controller-center-agent/${directory}/${attachment.id}-${safeName}`;

  async function copyPath() {
    try {
      await navigator.clipboard.writeText(cachePath);
      setCopyStatus("路径已复制");
    } catch {
      pathInput.current?.focus();
      pathInput.current?.select();
      setCopyStatus("路径已选中，可手动复制");
    }
  }

  return <section className="chat-attachment-cache">
    <label htmlFor={pathLabelId}>节点缓存路径</label>
    <div className="chat-attachment-cache-row">
      <input id={pathLabelId} ref={pathInput} readOnly value={cachePath} title={cachePath} onFocus={(event) => event.currentTarget.select()} />
      <button type="button" onClick={() => void copyPath()}>复制路径</button>
    </div>
    <p>Agent 接收文件后写入缓存。若设置了 <code>AGENT_DATA_DIR</code>，用该目录替换 <code>~/.controller-center-agent</code>。</p>
    <span className="chat-attachment-copy-status" role="status">{copyStatus}</span>
  </section>;
}

export function ChatAttachmentPreview({ attachment, conversationId, runtime, expired, onClose }: {
  attachment: AttachmentRecord;
  conversationId: string;
  runtime?: NodeRecord["runtime"];
  expired: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [content, setContent] = useState<PreviewContent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [serverExpired, setServerExpired] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const attachmentExpired = expired || serverExpired;
  const mediaType = attachment.mediaType.split(";", 1)[0]!.trim().toLowerCase();
  const isImage = imageTypes.has(mediaType);
  const isPdf = mediaType === "application/pdf" || /\.pdf$/iu.test(attachment.name);
  const isText = !isImage && !isPdf && (mediaType.startsWith("text/") || textTypes.has(mediaType) || textExtensions.test(attachment.name));

  function closePreview() {
    dialog.current?.close();
    onClose();
  }
  useBackLayer(true, closePreview, BackLayer.dialog);

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);

  useEffect(() => {
    if (expired) return;
    const controller = new AbortController();
    let objectUrl: string | undefined;
    void fetchChatAttachmentContent(conversationId, attachment.id, controller.signal).then(async (blob) => {
      const text = isText ? await blob.slice(0, textPreviewBytes).text() : undefined;
      if (controller.signal.aborted) return;
      // Treat uploads as downloads by default. Only explicitly supported image and PDF types get a preview URL.
      const previewBlob = blob.slice(0, blob.size, isImage ? mediaType : isPdf ? "application/pdf" : "application/octet-stream");
      objectUrl = URL.createObjectURL(previewBlob);
      setContent({ url: objectUrl, text, truncated: isText && blob.size > textPreviewBytes });
    }).catch((reason) => {
      if (controller.signal.aborted) return;
      if (reason instanceof ApiError && reason.status === 410) setServerExpired(true);
      else setError(formatErrorMessage(reason, "打开附件"));
    });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachment.id, conversationId, expired, isImage, isPdf, isText, mediaType]);

  return <dialog className="chat-attachment-dialog" ref={dialog} aria-labelledby={titleId} aria-modal="true"
    onCancel={(event) => { event.preventDefault(); closePreview(); }}>
    <header className="chat-attachment-header">
      <span className="chat-attachment-icon"><ToolIcon name="file" /></span>
      <div className="chat-attachment-name">
        <h2 id={titleId} title={attachment.name}>{attachment.name}</h2>
        <small>{sizeText(attachment.size)} · <time dateTime={attachment.expiresAt} title={new Date(attachment.expiresAt).toLocaleString("zh-CN")}>{expiryLabel(attachment.expiresAt, attachmentExpired)}</time></small>
      </div>
      <div className="chat-attachment-actions">
        {content && !attachmentExpired && <a href={content.url} download={attachment.name}><ToolIcon name="download" />下载</a>}
        <button type="button" className="icon-button" onClick={closePreview} aria-label="关闭附件预览"><ToolIcon name="close" /></button>
      </div>
    </header>
    <div className="chat-attachment-body">
      {runtime && <AttachmentCachePath attachment={attachment} runtime={runtime} />}
      {attachmentExpired ? <p role="status">附件已过期</p>
        : error ? <p role="alert">{error}</p>
        : !content ? <p role="status">正在读取附件…</p>
        : isImage && !imageFailed ? <img src={content.url} alt={attachment.name} onError={() => setImageFailed(true)} />
        : isPdf ? <iframe src={content.url} title={attachment.name} />
        : content.text !== undefined ? <><pre>{content.text}</pre>{content.truncated && <p>预览仅展示文件开头，下载后可查看完整内容。</p>}</>
        : <p>{imageFailed ? "图片无法预览，请下载后查看。" : "此文件可下载查看。"}</p>}
    </div>
  </dialog>;
}
