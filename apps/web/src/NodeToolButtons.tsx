import { useEffect, useState } from 'react';
import { toolInfo, type ToolInfo } from './node-tools-api';
import { ToolIcon } from './node-tools-ui';

function openNodeTool(nodeId: string, tool: 'terminal' | 'files', workspaceId?: string | null): void {
  const query = workspaceId ? `?${new URLSearchParams({ workspace: workspaceId })}` : '';
  window.open(`/nodes/${encodeURIComponent(nodeId)}/${tool}${query}`, '_blank', 'noopener');
}

export function openNodeTerminal(nodeId: string, workspaceId?: string | null): void {
  openNodeTool(nodeId, 'terminal', workspaceId);
}

export function NodeToolButtons({ nodeId, online, workspace }: { nodeId: string; online: boolean; workspace?: { id: string; name: string } | null }) {
  const [info, setInfo] = useState<ToolInfo | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true; setInfo(null); setError('');
    if (online) void toolInfo(nodeId).then((result) => { if (active) setInfo(result); }).catch(() => { if (active) setError('无法读取节点工具状态'); });
    return () => { active = false; };
  }, [nodeId, online]);
  const hint = !online ? '节点离线' : error || (!info ? '正在检查节点能力' : (!info.terminal || !info.files) ? '需升级 Agent 才能使用未启用的节点工具' : '');
  const terminalTitle = hint || (workspace ? `在工作空间“${workspace.name}”中打开独立终端` : '打开独立终端标签页');
  return <div className="node-tool-buttons" role="group" aria-label="节点工具">
    <button type="button" disabled={!online || !info?.terminal} title={terminalTitle} onClick={() => openNodeTerminal(nodeId, workspace?.id)}><ToolIcon name="terminal" /><span>新开终端</span></button>
    <button type="button" disabled={!online || !info?.files}
      title={hint || (workspace ? `打开工作空间“${workspace.name}”的文件` : '打开独立文件管理标签页')}
      onClick={() => openNodeTool(nodeId, 'files', workspace?.id)}><ToolIcon name="folder" /><span>节点文件</span></button>
    {hint ? <small>{hint}</small> : workspace && info?.terminal && <small title={workspace.name}>终端将在“{workspace.name}”中打开{info.terminalWorkspace ? '' : '（需升级 Agent）'}</small>}
  </div>;
}
