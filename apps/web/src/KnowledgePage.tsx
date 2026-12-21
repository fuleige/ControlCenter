import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { api, formatErrorMessage } from "./api";
import { BackLayer, useBackLayer } from "./back-navigation";
import {
  clearKnowledgeDraft, listKnowledgeDrafts, readKnowledgeDraft, writeKnowledgeDraft,
  type DraftFields, type KnowledgeDraft,
} from "./knowledge-drafts";
import { FileConfirmDialog, ToolIcon } from "./node-tools-ui";
import "./knowledge.css";

interface KnowledgeNote extends KnowledgeDraft {
  createdAt: string;
  updatedAt: string;
}

interface NoteList {
  data: Array<Pick<KnowledgeNote, "id" | "title" | "tags" | "pinned" | "updatedAt"> & {
    preview: string;
    titleMatches?: Array<[number, number]>;
    previewMatches?: Array<[number, number]>;
  }>;
  tags: string[];
  before: string | null;
}

const notesPath = "/api/knowledge/notes";
const notePath = (id: string) => `${notesPath}/${encodeURIComponent(id)}`;
const date = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" });

function saveNote(draft: KnowledgeDraft): Promise<{ note: KnowledgeNote }> {
  const { id, ...input } = draft;
  return api(notePath(id), { method: "PUT", body: JSON.stringify(input) });
}

function highlighted(text: string, matches: Array<[number, number]> = []): ReactNode {
  if (!matches.length) return text;
  let offset = 0;
  const parts: ReactNode[] = [];
  for (const [start, end] of matches) {
    parts.push(text.slice(offset, start), <mark key={start}>{text.slice(start, end)}</mark>);
    offset = end;
  }
  parts.push(text.slice(offset));
  return parts;
}

export function KnowledgeEditor({ draft, onCancel, onSaved, renderMarkdown }: {
  draft: KnowledgeDraft;
  onCancel: () => void;
  onSaved: (note: KnowledgeNote) => void;
  renderMarkdown: (body: string) => ReactNode;
}) {
  const formId = useId();
  const [restored] = useState(() => readKnowledgeDraft(draft));
  const base = restored?.draft.base ?? draft;
  const initialTags = base.tags.join(" ");
  const [fields, setFields] = useState<DraftFields>(() => restored?.draft.fields ?? {
    title: base.title, body: base.body, tags: initialTags,
  });
  const { title, body, tags } = fields;
  const draftToken = useRef(restored?.token ?? null);
  const [draftStatus, setDraftStatus] = useState<"kept" | "unavailable" | null>(restored ? "kept" : null);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [preview, setPreview] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const cancel = () => {
    if (pending) return false;
    onCancel();
  };
  useBackLayer(true, cancel, BackLayer.dialog);

  function remember(next: DraftFields): void {
    const token = writeKnowledgeDraft(base, next);
    if (token) draftToken.current = token;
    setDraftStatus(token ? "kept" : "unavailable");
  }

  function changeField(field: keyof DraftFields, value: string): void {
    const next = { ...fields, [field]: value };
    setFields(next);
    if (next.title === base.title && next.body === base.body && next.tags === initialTags) {
      clearKnowledgeDraft(base, draftToken.current);
      draftToken.current = null;
      setDraftStatus(null);
      setConfirmDiscard(false);
    } else {
      remember(next);
    }
  }

  return <FileConfirmDialog className="knowledge-editor" title={base.revision ? "编辑笔记" : base.source ? "保存到知识库" : "新建笔记"}
    onCancel={cancel} pending={pending} actions={<>
      <button className="node-tool-button" type="button" onClick={cancel} disabled={pending}>取消</button>
      <button className="primary-button" type="submit" form={formId} disabled={pending || !title.trim() || !body.trim()}>
        {pending ? "保存中…" : "保存笔记"}
      </button>
    </>}>
    <form id={formId} className="knowledge-editor-form" onSubmit={async (event) => {
      event.preventDefault();
      if (pending || !title.trim() || !body.trim()) return;
      const normalizedTags = tags.trim();
      if (/[,，]/u.test(normalizedTags)) {
        setError("标签之间请用空格分隔。");
        return;
      }
      const tagList = normalizedTags === initialTags ? base.tags : normalizedTags.split(/\s+/u).filter(Boolean);
      if (tagList.length > 16 || tagList.some((tag) => tag.length > 32)) {
        setError("最多可添加 16 个标签，每个标签最多 32 字。");
        return;
      }
      setPending(true);
      setError("");
      remember(fields);
      try {
        const { note } = await saveNote({ ...base, title, body, tags: tagList });
        clearKnowledgeDraft(base, draftToken.current);
        onSaved(note);
      } catch (reason) {
        setError(formatErrorMessage(reason, "保存笔记"));
      } finally {
        setPending(false);
      }
    }}>
      <label>标题<input value={title} onChange={(event) => changeField("title", event.target.value)} maxLength={160} required disabled={pending} /></label>
      <label>标签<input value={tags} onChange={(event) => changeField("tags", event.target.value)} placeholder="用空格分隔" disabled={pending} /></label>
      <div className="knowledge-editor-body-label">
        <label htmlFor={`${formId}-body`}>正文（Markdown）</label>
        <button className="node-tool-button" type="button" aria-pressed={preview}
          onClick={() => setPreview((current) => !current)}>{preview ? "继续编辑" : "预览"}</button>
      </div>
      {preview && <div className="knowledge-editor-preview">{body.trim() ? renderMarkdown(body) : "还没有正文"}</div>}
      <textarea id={`${formId}-body`} value={body} onChange={(event) => changeField("body", event.target.value)} maxLength={128_000}
        hidden={preview} disabled={pending} required spellCheck={false} />
      {base.source && <small className="knowledge-source-label">摘自 {base.source.title}</small>}
      {draftStatus && <div className="knowledge-editor-draft">
        <small role="status">{draftStatus === "kept" ? "草稿已保留在此设备" : "此设备暂时无法保存草稿"}</small>
        {confirmDiscard ? <>
          <button className="node-tool-button" type="button" onClick={() => setConfirmDiscard(false)}>继续编辑</button>
          <button className="node-tool-button knowledge-delete" type="button" disabled={pending} onClick={() => {
            clearKnowledgeDraft(base, draftToken.current);
            onCancel();
          }}>确认放弃草稿</button>
        </> : <button className="node-tool-button" type="button" disabled={pending}
          onClick={() => setConfirmDiscard(true)}>放弃草稿</button>}
      </div>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  </FileConfirmDialog>;
}

function downloadNote(note: KnowledgeNote): void {
  const name = note.title.replace(/[<>:"/\\|?*\u0000-\u001f]/gu, "_").trim().slice(0, 80) || "笔记";
  const tags = note.tags.length ? `标签：${note.tags.join(" ")}\n\n` : "";
  const markdown = `# ${note.title}\n\n${tags}${note.body}\n`;
  const url = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${name}.md`;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

export function KnowledgePage({ hidden, makeId, onBack, onOpenSource, renderMarkdown }: {
  hidden: boolean;
  makeId: () => string;
  onBack: () => void;
  onOpenSource: (conversationId: string, messageId: string) => Promise<void>;
  renderMarkdown: (body: string) => ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [tag, setTag] = useState("");
  const [result, setResult] = useState<(NoteList & { query: string; tag: string }) | null>(null);
  const [listBusy, setListBusy] = useState(false);
  const [listError, setListError] = useState("");
  const [listRefresh, setListRefresh] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [note, setNote] = useState<KnowledgeNote | null>(null);
  const [detailError, setDetailError] = useState("");
  const [readAttempt, setReadAttempt] = useState(0);
  const [editor, setEditor] = useState<KnowledgeDraft | null>(null);
  const [drafts, setDrafts] = useState<ReturnType<typeof listKnowledgeDrafts>>([]);
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [deleting, setDeleting] = useState<KnowledgeNote | null>(null);
  const [action, setAction] = useState<"pin" | "source" | "delete" | null>(null);
  const [actionError, setActionError] = useState("");
  const listController = useRef<AbortController | null>(null);
  const list = result?.query === query && result.tag === tag ? result : null;
  const selected = note?.id === selectedId ? note : null;
  const source = selected?.source;

  useEffect(() => {
    if (!hidden && !editor) setDrafts(listKnowledgeDrafts());
  }, [editor, hidden]);

  const loadList = useCallback(async (before: string | null = null) => {
    listController.current?.abort();
    const controller = new AbortController();
    listController.current = controller;
    setListBusy(true);
    setListError("");
    try {
      const page = await api<NoteList>(`${notesPath}/search`, {
        method: "POST", body: JSON.stringify({ query, tag, before }), signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setResult((current) => {
        const existing = before && current?.query === query && current.tag === tag ? current.data : [];
        const ids = new Set(existing.map((item) => item.id));
        return { ...page, query, tag, data: [...existing, ...page.data.filter((item) => !ids.has(item.id))] };
      });
    } catch (reason) {
      if (!controller.signal.aborted) setListError(formatErrorMessage(reason, "读取知识库"));
    } finally {
      if (!controller.signal.aborted) setListBusy(false);
    }
  }, [query, tag]);

  useEffect(() => {
    if (hidden) return;
    const timer = window.setTimeout(() => void loadList(), query ? 160 : 0);
    return () => {
      window.clearTimeout(timer);
      listController.current?.abort();
    };
  }, [hidden, listRefresh, loadList, query]);

  useEffect(() => {
    if (hidden || !selectedId) return;
    const controller = new AbortController();
    setDetailError("");
    void api<{ note: KnowledgeNote }>(notePath(selectedId), { signal: controller.signal }).then(({ note: incoming }) => {
      if (!controller.signal.aborted) setNote((current) => current?.id === incoming.id && current.revision > incoming.revision ? current : incoming);
    }).catch((reason) => {
      if (!controller.signal.aborted) setDetailError(formatErrorMessage(reason, "读取笔记"));
    });
    return () => controller.abort();
  }, [hidden, selectedId, readAttempt]);

  function selectNote(id: string | null): void {
    setSelectedId(id);
    setDetailError("");
    setActionError("");
  }

  function saved(current: KnowledgeNote): void {
    setEditor(null);
    setNote(current);
    selectNote(current.id);
    setListRefresh((current) => current + 1);
  }

  async function run(next: NonNullable<typeof action>, operation: string, work: () => Promise<void>): Promise<void> {
    if (action) return;
    setAction(next);
    setActionError("");
    try { await work(); }
    catch (reason) { setActionError(formatErrorMessage(reason, operation)); }
    finally { setAction(null); }
  }

  useBackLayer(!hidden && selectedId !== null, () => {
    if (action) return false;
    selectNote(null);
  }, BackLayer.panel);
  useBackLayer(!hidden && deleting !== null, () => {
    if (action) return false;
    setDeleting(null);
  }, BackLayer.dialog);

  return <main hidden={hidden} className={`knowledge-page${selectedId ? " knowledge-note-open" : ""}`} aria-label="知识库">
    <header className="knowledge-page-header">
      <button className="node-tool-button knowledge-back" aria-label={selectedId ? "返回笔记列表" : "返回对话"} type="button"
        onClick={() => selectedId ? selectNote(null) : onBack()} disabled={Boolean(action)}><ToolIcon name="back" /></button>
      <h1>知识库</h1>
      <button className="primary-button" type="button" disabled={Boolean(action)} onClick={() => {
        setEditor({ id: makeId(), title: "", body: "", tags: [], source: null, pinned: false, revision: 0 });
      }}>新建笔记</button>
    </header>
    <div className="knowledge-workspace">
      <aside className="knowledge-list" aria-label="笔记列表">
        <div className="knowledge-filters">
          <label className="knowledge-search"><ToolIcon name="search" />
            <input type="search" aria-label="搜索知识库" placeholder="搜索标题或正文" title="多个关键词用空格分隔" value={query} maxLength={120}
              onChange={(event) => setQuery(event.target.value)} />
          </label>
          <select aria-label="按标签筛选" value={tag} onChange={(event) => setTag(event.target.value)}>
            <option value="">全部标签</option>
            {tag && !result?.tags.includes(tag) && <option value={tag}>{tag}</option>}
            {result?.tags.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </div>
        <div className="knowledge-list-items">
          {drafts.length > 0 && <div className="knowledge-local-drafts">
            <button className="node-tool-button" type="button" aria-expanded={draftsOpen}
              onClick={() => setDraftsOpen((open) => !open)}>本机草稿（{drafts.length}）</button>
            {draftsOpen && drafts.map(({ base, fields, updatedAt }) => <button className="knowledge-list-item" key={base.id}
              type="button" disabled={Boolean(action)} onClick={() => setEditor(base)}>
              <strong>{fields.title.trim() || "未命名笔记"}</strong>
              <small>{date.format(new Date(updatedAt))}</small>
            </button>)}
          </div>}
          {listError && <div className="knowledge-list-status" role="alert">
            <p>{listError}</p><button className="node-tool-button" type="button" onClick={() => void loadList()}>重试</button>
          </div>}
          {!list && !listError && <p className="knowledge-list-status" role="status">正在读取笔记…</p>}
          {list && list.data.length === 0 && !listError && <p className="knowledge-list-status">
            {query || tag ? "没有匹配的笔记" : "还没有笔记"}
          </p>}
          {list?.data.map((item) => <button key={item.id} type="button" className="knowledge-list-item"
            aria-current={selectedId === item.id ? "true" : undefined} disabled={Boolean(action)}
            onClick={() => { selectNote(item.id); setReadAttempt((current) => current + 1); }}>
            <strong>{item.pinned && <span className="knowledge-pinned">置顶</span>}{highlighted(item.title, item.titleMatches)}</strong>
            <span className="knowledge-list-preview">{highlighted(item.preview, item.previewMatches)}</span>
            <small>{item.tags.length > 0 && `${item.tags.join(" ")} · `}{date.format(new Date(item.updatedAt))}</small>
          </button>)}
          {list?.before && <button className="node-tool-button knowledge-more" type="button" disabled={listBusy}
            onClick={() => void loadList(list.before)}>{listBusy ? "读取中…" : "加载更多"}</button>}
        </div>
      </aside>
      <section className="knowledge-reader" aria-label="笔记内容">
        {detailError ? <div className="knowledge-reader-status" role="alert">
          <p>{detailError}</p><button className="node-tool-button" type="button" onClick={() => setReadAttempt((current) => current + 1)}>重试</button>
        </div> : selected ? <>
          <div className="knowledge-note-header">
            <h2>{selected.title}</h2>
            <div className="knowledge-note-meta">
              {selected.tags.map((value) => <button className="knowledge-tag" type="button" key={value} disabled={Boolean(action)} onClick={() => {
                setTag(value);
                selectNote(null);
              }}>{value}</button>)}
              <time dateTime={selected.updatedAt}>{date.format(new Date(selected.updatedAt))}</time>
            </div>
            <div className="knowledge-note-actions">
              <button className="node-tool-button" type="button" disabled={Boolean(action)} onClick={() => {
                setActionError("");
                setEditor(selected);
              }}>编辑</button>
              <button className="node-tool-button" type="button" disabled={Boolean(action)} onClick={() => void run("pin", "修改置顶", async () => {
                saved((await saveNote({ ...selected, pinned: !selected.pinned })).note);
              })}>{selected.pinned ? "取消置顶" : "置顶"}</button>
              <button className="node-tool-button" type="button" onClick={() => downloadNote(selected)}>导出 Markdown</button>
              <button className="node-tool-button knowledge-delete" type="button" disabled={Boolean(action)} onClick={() => {
                setActionError("");
                setDeleting(selected);
              }}>删除</button>
            </div>
          </div>
          {source && <button className="knowledge-source" type="button" disabled={Boolean(action)}
            onClick={() => void run("source", "打开原对话", () => onOpenSource(source.conversationId, source.messageId))}>
            <ToolIcon name="link" /><span>原对话 · {source.title}</span><ToolIcon name="arrow" />
          </button>}
          {actionError && !deleting && <p className="form-error" role="alert">{actionError}</p>}
          <article className="knowledge-note-body">{renderMarkdown(selected.body)}</article>
        </> : (selectedId || Boolean(list?.data.length)) && <p className="knowledge-reader-status">
          {selectedId ? "正在读取笔记…" : "从列表选择一篇笔记"}
        </p>}
      </section>
    </div>
    {!hidden && editor && <KnowledgeEditor draft={editor} onCancel={() => setEditor(null)} onSaved={saved} renderMarkdown={renderMarkdown} />}
    {!hidden && deleting && <FileConfirmDialog title="删除笔记？" pending={action === "delete"} onCancel={() => setDeleting(null)} actions={<>
      <button className="node-tool-button" type="button" disabled={Boolean(action)} onClick={() => setDeleting(null)}>取消</button>
      <button className="danger-button" type="button" disabled={Boolean(action)} onClick={() => void run("delete", "删除笔记", async () => {
        const localDraft = readKnowledgeDraft(deleting);
        await api(`${notePath(deleting.id)}?revision=${deleting.revision}`, { method: "DELETE" });
        clearKnowledgeDraft(deleting, localDraft?.token ?? null);
        setDrafts(listKnowledgeDrafts());
        selectNote(null);
        setNote(null);
        setDeleting(null);
        setListRefresh((current) => current + 1);
      })}>{action === "delete" ? "删除中…" : "确认删除"}</button>
    </>}>
      <p>删除「{deleting.title}」？</p>
      {actionError && <p className="form-error" role="alert">{actionError}</p>}
    </FileConfirmDialog>}
  </main>;
}
