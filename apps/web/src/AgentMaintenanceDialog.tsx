import { useEffect, useState } from 'react';
import {
  AGENT_MAINTENANCE_CAPABILITY, AGENT_UPDATE_TARGET_PREFIX, isNewerAgentVersion,
  type AgentMaintenanceAction, type AgentMaintenanceEvent, type AgentMaintenanceJob, type AgentNetworkRoute,
} from '@controller-center/protocol';
import { api, formatErrorMessage } from './api';
import { FileConfirmDialog, ToolIcon, sizeText } from './node-tools-ui';
import { RuntimeIcon } from './RuntimeIcon';
import type { NodeRecord } from './types';

interface MaintenanceState { version: string; targets: string[]; jobs: AgentMaintenanceJob[] }
const endpoint = '/api/agent-maintenance';
const stepLabel: Record<AgentMaintenanceEvent['step'], string> = {
  queued: '等待执行',
  working: '已下发，等待节点回报',
  downloading: '正在下载安装包',
  verifying: '正在校验安装包',
  extracting: '正在解压和检查安装包',
  'preparing-restart': '正在准备切换版本',
  restarting: '正在重启，等待节点重新连接',
  completed: '已完成',
  failed: '失败',
};
const actionLabel = { 'update-agent': '更新 Agent', 'restart-agent': '重启 Agent', 'check-cli': '检查 CLI 版本', 'update-cli': '更新 CLI' };
const routeLabel: Record<AgentNetworkRoute, string> = {
  'forced-direct': '直连控制中心（启动参数）',
  direct: '直连控制中心（无匹配代理或命中 NO_PROXY）',
  proxy: '通过代理连接控制中心',
};

function MaintenanceJobStatus({ job }: { job: AgentMaintenanceJob }) {
  const { download, events } = job;
  const step = events?.at(-1)?.step ?? job.phase;
  return <div className="agent-maintenance-job-details">
    <p role="status" className="agent-maintenance-job" data-phase={job.phase}>
      <ToolIcon name={job.phase === 'completed' ? 'check' : job.phase === 'failed' ? 'info' : 'refresh'} />
      {actionLabel[job.action]} · {job.error || stepLabel[step]}
    </p>
    {download && <>
      {step === 'downloading' && <div className="agent-maintenance-download">
        <progress aria-label="Agent 安装包下载进度" value={download.receivedBytes} max={download.totalBytes} />
        <span>{sizeText(download.receivedBytes)} / {sizeText(download.totalBytes)} · {Math.floor(download.receivedBytes / download.totalBytes * 100)}%</span>
      </div>}
      <p className="agent-maintenance-note"><ToolIcon name="info" />{routeLabel[download.route]}</p>
    </>}
    {events && events.length > 0 && <details className="agent-maintenance-log">
      <summary>维护日志</summary>
      <ol>{events.map(event => <li key={event.step}>
        <time dateTime={event.at}>{new Date(event.at).toLocaleTimeString()}</time>
        <span>{stepLabel[event.step]}</span>
      </li>)}</ol>
    </details>}
  </div>;
}

export function AgentMaintenanceDialog({ nodes, close }: { nodes: NodeRecord[]; close: () => void }) {
  const [state, setState] = useState<MaintenanceState | null>(null);
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [submission, setSubmission] = useState<{ action: AgentMaintenanceAction; nodeIds: string[] } | null>(null);
  const [error, setError] = useState('');
  const [refreshError, setRefreshError] = useState('');
  const submitting = Boolean(submission);
  useEffect(() => {
    if (submitting) return;
    const controller = new AbortController();
    let timer: number;
    const refresh = async () => {
      try {
        const result = await api<MaintenanceState>(endpoint, { signal: controller.signal });
        if (!controller.signal.aborted) {
          setState(result);
          setRefreshError('');
        }
      } catch (reason) {
        if (!controller.signal.aborted) setRefreshError(formatErrorMessage(reason, '读取节点维护状态'));
      } finally {
        if (!controller.signal.aborted) timer = window.setTimeout(refresh, 2_000);
      }
    };
    void refresh();
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [submitting]);

  const rows = nodes.filter(node => !node.runtimeRemovedAt && node.accessMode !== 'revoked').map(node => {
    const job = state?.jobs.find(candidate => candidate.nodeId === node.id);
    const pending = job && job.phase !== 'completed' && job.phase !== 'failed';
    const supported = Boolean(node.capabilities?.includes(AGENT_MAINTENANCE_CAPABILITY));
    const target = node.capabilities?.find(value => value.startsWith(AGENT_UPDATE_TARGET_PREFIX))?.slice(AGENT_UPDATE_TARGET_PREFIX.length);
    const newer = Boolean(state && isNewerAgentVersion(state.version, node.agentVersion));
    const available = Boolean(target && state?.targets.includes(target));
    const online = node.status === 'online';
    const ready = online && supported && !pending && Boolean(state);
    return { node, job, pending, supported, online, ready, canUpdate: ready && newer && available && !node.activeRuns, newer, available };
  });
  const eligible = rows.filter(row => row.canUpdate);
  const selected = eligible.filter(row => selection.has(row.node.id));
  const pendingCount = rows.filter(row => row.pending || submission?.nodeIds.includes(row.node.id)).length;

  async function submit(action: AgentMaintenanceAction, nodeIds: string[]) {
    if (submitting || !nodeIds.length) return;
    setSubmission({ action, nodeIds });
    setError('');
    try {
      const { jobs } = await api<{ jobs: AgentMaintenanceJob[] }>(endpoint, { method: 'POST', body: JSON.stringify({ action, nodeIds }) });
      setState(existing => existing && { ...existing, jobs: [...existing.jobs.filter(job => !nodeIds.includes(job.nodeId)), ...jobs] });
    } catch (reason) { setError(formatErrorMessage(reason, actionLabel[action])); }
    finally { setSubmission(null); }
  }

  return <FileConfirmDialog title="节点维护" titleIcon="wrench" className="agent-maintenance-dialog" onCancel={close} actions={<>
    <button type="button" className="node-tool-button" onClick={close}>关闭</button>
    <button type="button" className="node-tool-button node-tool-button-primary" disabled={!selected.length || submitting}
      onClick={() => void submit('update-agent', selected.map(row => row.node.id))}><ToolIcon name="download" />批量更新 Agent{selected.length ? `（${selected.length}）` : ''}</button>
  </>}>
    <div className="agent-maintenance-list">
      {(error || refreshError) && <p role="alert" className="node-tools-error">{error || refreshError}</p>}
      <div className="agent-maintenance-toolbar">
        {eligible.length > 0 && <label><input type="checkbox" checked={selected.length === eligible.length} disabled={submitting}
          ref={input => { if (input) input.indeterminate = selected.length > 0 && selected.length < eligible.length; }}
          onChange={event => setSelection(event.target.checked ? new Set(eligible.map(row => row.node.id)) : new Set())} />全选可更新节点</label>}
        <span><ToolIcon name={eligible.length ? 'download' : 'info'} />{!state ? '正在读取维护状态…'
          : pendingCount ? `${pendingCount} 台维护中` : eligible.length ? `${eligible.length} 台可更新` : '暂无可更新的在线节点'}</span>
      </div>
      {!rows.length && <p className="agent-maintenance-empty">暂无已接入的节点。</p>}
      {rows.map(({ node, job, pending, supported, online, ready, canUpdate, newer, available }) => {
        const cli = node.runtime === 'claude' ? 'Claude Code' : 'Codex';
        const idle = ready && !node.activeRuns && !submitting;
        const checked = canUpdate && selection.has(node.id);
        const submittingAction = submission?.nodeIds.includes(node.id) ? submission.action : undefined;
        const status = submittingAction ? '提交中' : pending ? '维护中' : !online ? '离线' : node.activeRuns > 0 ? '有任务在运行' : '在线';
        const note = online && !supported ? '安装新版 Agent 并通过 agent.sh 启动后可维护' : online && newer && !available ? '当前平台暂无更新包' : '';
        const cliVersion = job?.cliVersion || node.codexVersion;
        return <article key={node.id} className="agent-maintenance-row" data-selected={checked}>
          <header className="agent-maintenance-node">
            <div className="agent-maintenance-select">{canUpdate && <input type="checkbox" aria-label={`选择 ${node.name} ${cli}`} checked={checked} disabled={submitting}
              onChange={event => {
                const checked = event.target.checked;
                setSelection(old => { const next = new Set(old); if (checked) next.add(node.id); else next.delete(node.id); return next; });
              }} />}</div>
            <span className="agent-maintenance-runtime" data-runtime={node.runtime}><RuntimeIcon runtime={node.runtime} size={18} /></span>
            <div className="agent-maintenance-identity"><strong>{node.name}</strong><small>{cli} · {node.platform} {node.arch}</small></div>
            <span className="agent-maintenance-status" data-state={pending || submittingAction ? 'pending' : !online ? 'offline' : node.activeRuns > 0 ? 'busy' : 'online'}><i aria-hidden="true" />{status}</span>
          </header>
          <div className="agent-maintenance-node-content">
            <div className="agent-maintenance-versions">
              <span><span>Agent</span> <strong>v{node.agentVersion}</strong>{newer && available && state && <><ToolIcon name="arrow" /><strong className="agent-maintenance-target">v{state.version}</strong></>}</span>
              <span className="agent-maintenance-cli-version" title={cliVersion}><span>CLI</span> {cliVersion && cliVersion !== 'unavailable' ? cliVersion : '未知'}</span>
            </div>
            {note && <p className="agent-maintenance-note"><ToolIcon name="info" />{note}</p>}
            {submittingAction && !pending
              ? <p role="status" className="agent-maintenance-job"><ToolIcon name="refresh" />{actionLabel[submittingAction]} · 正在提交</p>
              : job && <MaintenanceJobStatus job={job} />}
            {online && supported && <div className="agent-maintenance-actions">
              <button type="button" className="node-tool-button agent-maintenance-update" disabled={!canUpdate || submitting} onClick={() => void submit('update-agent', [node.id])}><ToolIcon name="download" />更新 Agent</button>
              <button type="button" className="node-tool-button" disabled={!idle} onClick={() => void submit('restart-agent', [node.id])}><ToolIcon name="refresh" />重启 Agent</button>
              <button type="button" className="node-tool-button" disabled={!ready || submitting} onClick={() => void submit('check-cli', [node.id])}><ToolIcon name="search" />检查版本</button>
              <button type="button" className="node-tool-button" disabled={!idle} onClick={() => void submit('update-cli', [node.id])}><ToolIcon name="terminal" />更新 {cli}</button>
            </div>}
          </div>
        </article>;
      })}
    </div>
  </FileConfirmDialog>;
}
