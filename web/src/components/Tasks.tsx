import { useEffect, useState } from 'react';
import type { BlackboardEntry, BlackboardResponse, TaskListResponse, TaskRecord } from '../types';
import { errorFrom, formatStamp, type FetchRuntime, type PushActivity } from '../api';
import {
  cancelTask,
  getLegacyTask,
  getTask,
  getTaskEvents,
  getTaskResult,
  getTaskTrace,
  getTaskTree,
  listAgentMessages,
  listLegacyTasks,
  type AgentMessage,
  type LegacyCollabTask,
  type TaskEvent,
  type TaskTreeNode,
} from '../lhApi';

type TasksProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
};

const TERMINAL = new Set(['done', 'completed', 'failed', 'cancelled', 'canceled', 'succeeded', 'error']);

type TaskDetail = {
  record: TaskRecord | null;
  tree: TaskTreeNode | null;
  events: TaskEvent[];
  result: string;
  trace: unknown;
  messages: AgentMessage[];
  board: BlackboardEntry[];
  errors: string[];
};

function settled<T>(result: PromiseSettledResult<T>, fallback: T, label: string, errors: string[], quiet404 = false): T {
  if (result.status === 'fulfilled') return result.value;
  const message = String(result.reason);
  if (!(quiet404 && message.includes('404'))) errors.push(`${label}：${message}`);
  return fallback;
}

function TreeNode({ node, depth = 0 }: { node: TaskTreeNode; depth?: number }) {
  const task = node.task;
  return (
    <li>
      <span>{task?.description || task?.id || '子任务'}</span>
      <small className="muted"> {[task?.status, task?.role].filter(Boolean).join(' · ')}</small>
      {node.children?.length && depth < 6 ? (
        <ul className="task-tree">{node.children.map((child, index) => <TreeNode node={child} depth={depth + 1} key={child.task?.id || index} />)}</ul>
      ) : null}
    </li>
  );
}

export function Tasks({ fetchRuntime, pushActivity }: TasksProps) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [detail, setDetail] = useState<TaskDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [cancelling, setCancelling] = useState('');
  const [legacy, setLegacy] = useState<LegacyCollabTask[]>([]);
  const [legacyError, setLegacyError] = useState('');
  const [legacyOpen, setLegacyOpen] = useState('');
  const [legacyDetail, setLegacyDetail] = useState<LegacyCollabTask | null>(null);

  async function loadTasks() {
    setLoading(true);
    setError('');
    try {
      const response = await fetchRuntime('/v1/tasks?limit=200');
      if (!response.ok) throw new Error(await errorFrom(response, 'tasks'));
      const payload = (await response.json()) as TaskListResponse;
      setTasks(payload.tasks || []);
    } catch (err) {
      setError(String(err));
      pushActivity('error', '任务不可用', String(err));
    } finally {
      setLoading(false);
    }
    try {
      setLegacy(await listLegacyTasks(fetchRuntime));
      setLegacyError('');
    } catch (err) {
      setLegacy([]);
      setLegacyError(String(err));
    }
  }

  async function loadBoard(taskId: string): Promise<BlackboardEntry[]> {
    const response = await fetchRuntime(`/v1/agents/blackboard?task_id=${encodeURIComponent(taskId)}`);
    if (!response.ok) throw new Error(await errorFrom(response, 'blackboard'));
    return ((await response.json()) as BlackboardResponse).items || [];
  }

  // Android TaskDetailScreen loads every facet at once; missing ones degrade to empty.
  async function openTask(taskId: string) {
    setSelected(taskId);
    setDetail(null);
    setDetailLoading(true);
    const [record, tree, events, result, trace, messages, board] = await Promise.allSettled([
      getTask(fetchRuntime, taskId),
      getTaskTree(fetchRuntime, taskId),
      getTaskEvents(fetchRuntime, taskId),
      getTaskResult(fetchRuntime, taskId),
      getTaskTrace(fetchRuntime, taskId),
      listAgentMessages(fetchRuntime, taskId, 50),
      loadBoard(taskId),
    ]);
    const errors: string[] = [];
    setDetail({
      record: settled<TaskRecord | null>(record, null, '任务', errors),
      tree: settled<TaskTreeNode | null>(tree, null, '任务树', errors, true),
      events: settled<TaskEvent[]>(events, [], '事件', errors),
      result: settled(result, '', '结果', errors, true),
      trace: settled<unknown>(trace, null, '规划轨迹', errors, true),
      messages: settled<AgentMessage[]>(messages, [], '消息', errors),
      board: settled<BlackboardEntry[]>(board, [], '黑板', errors),
      errors,
    });
    setDetailLoading(false);
  }

  async function cancel(id: string, isLegacy: boolean) {
    setCancelling(id);
    try {
      await cancelTask(fetchRuntime, id, isLegacy);
      pushActivity('status', '已请求取消', id);
      await loadTasks();
      if (isLegacy && legacyOpen === id) setLegacyDetail(await getLegacyTask(fetchRuntime, id));
      if (!isLegacy && selected === id) void openTask(id);
    } catch (err) {
      pushActivity('error', '取消失败', String(err));
    } finally {
      setCancelling('');
    }
  }

  async function toggleLegacy(id: string) {
    if (legacyOpen === id) {
      setLegacyOpen('');
      setLegacyDetail(null);
      return;
    }
    setLegacyOpen(id);
    setLegacyDetail(null);
    try {
      setLegacyDetail(await getLegacyTask(fetchRuntime, id));
    } catch (err) {
      pushActivity('error', '协作任务不可用', String(err));
    }
  }

  useEffect(() => {
    void loadTasks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function renderDetail() {
    if (detailLoading) return <p className="muted">正在读取任务详情…</p>;
    if (!detail) return null;
    const record = detail.record;
    return (
      <div className="task-detail">
        {detail.errors.map((line) => <p className="error-text" key={line}>{line}</p>)}
        {record ? (
          <p className="muted">
            {[record.status, record.mode, record.role, record.source, formatStamp(record.completed_at || record.started_at || record.created_at)].filter(Boolean).join(' · ')}
          </p>
        ) : null}
        {detail.result ? (
          <section><h3>结果</h3><pre className="runtime-preview">{detail.result}</pre></section>
        ) : null}
        {detail.tree?.children?.length ? (
          <section><h3>子任务</h3><ul className="task-tree">{detail.tree.children.map((child, index) => <TreeNode node={child} key={child.task?.id || index} />)}</ul></section>
        ) : null}
        {detail.events.length ? (
          <section>
            <h3>事件 · {detail.events.length}</h3>
            <ol className="task-events">
              {detail.events.slice(-40).map((event, index) => (
                <li key={`${event.time || ''}-${index}`}>
                  <small className="muted">{formatStamp(event.time)}</small> <strong>{event.type}</strong>
                  {event.status ? ` · ${event.status}` : ''}
                  {event.progress != null ? ` · ${Math.round(event.progress * 100)}%` : ''}
                  {event.message ? <div>{event.message}</div> : null}
                  {event.error ? <div className="error-text">{event.error}</div> : null}
                </li>
              ))}
            </ol>
          </section>
        ) : null}
        {detail.messages.length ? (
          <section>
            <h3>Agent 消息 · {detail.messages.length}</h3>
            {detail.messages.map((message, index) => (
              <div className="runtime-board-item" key={message.id || index}>
                <strong>{[message.from, message.to].filter(Boolean).join(' → ')}</strong>
                <span>{message.type}</span>
                <small className="muted">{formatStamp(message.timestamp)}</small>
              </div>
            ))}
          </section>
        ) : null}
        <section>
          <h3>黑板</h3>
          {!detail.board.length ? <p className="muted">还没有黑板记录</p> : null}
          {detail.board.map((entry) => (
            <div className="runtime-board-item" key={`${entry.key}-${entry.updated_at || ''}`}>
              <strong>{entry.key}</strong>
              <span>{entry.value}</span>
              <small className="muted">{[entry.author, formatStamp(entry.updated_at)].filter(Boolean).join(' · ')}</small>
            </div>
          ))}
        </section>
        {detail.trace ? (
          <details>
            <summary>规划轨迹</summary>
            <pre className="runtime-preview">{JSON.stringify(detail.trace, null, 2)}</pre>
          </details>
        ) : null}
      </div>
    );
  }

  return (
    <div className="runtime-page">
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">运行时</span>
          <h2>任务</h2>
          <p className="settings-desc">列出 `/v1/tasks`。点开一行读取任务详情：结果、子任务、事件、agent 消息和黑板。</p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadTasks()} disabled={loading}>
            {loading ? '正在刷新' : '刷新'}
          </button>
        </div>
      </header>

      {error ? <div className="empty-line error-text">{error}</div> : null}
      {!loading && !tasks.length ? <div className="empty-line">还没有任务</div> : null}

      <div className="runtime-list">
        {tasks.map((task) => {
          const open = selected === task.id;
          const running = !TERMINAL.has((task.status || '').toLowerCase());
          return (
            <article className="panel runtime-card" key={task.id}>
              <div className="panel-head">
                <h2>{task.description || task.id}</h2>
                <span className="status-chip idle">{task.status || 'unknown'}</span>
              </div>
              <div className="panel-body">
                <p className="muted">
                  {[task.mode, task.source, task.role, formatStamp(task.created_at)].filter(Boolean).join(' · ')}
                </p>
                <div className="panel-actions">
                  <button
                    className="ghost"
                    type="button"
                    onClick={() => {
                      if (open) {
                        setSelected('');
                        setDetail(null);
                        return;
                      }
                      void openTask(task.id);
                    }}
                  >
                    {open ? '收起' : '详情'}
                  </button>
                  {running ? (
                    <button className="ghost" type="button" disabled={cancelling === task.id} onClick={() => void cancel(task.id, false)}>
                      {cancelling === task.id ? '正在取消…' : '取消'}
                    </button>
                  ) : null}
                </div>
                {open ? renderDetail() : null}
              </div>
            </article>
          );
        })}
      </div>

      <section className="settings-section" aria-labelledby="legacy-tasks-heading">
        <div className="section-head">
          <h3 id="legacy-tasks-heading">协作任务（旧接口）</h3>
          <span className="section-count">{legacy.length} 项</span>
        </div>
        {legacyError ? <div className="empty-line error-text">{legacyError}</div> : null}
        {!legacyError && !legacy.length ? <div className="empty-line">没有协作任务</div> : null}
        <div className="runtime-list">
          {legacy.map((task) => {
            const open = legacyOpen === task.id;
            const shown = open && legacyDetail ? legacyDetail : task;
            const running = !TERMINAL.has((task.state || '').toLowerCase());
            return (
              <article className="panel runtime-card" key={task.id}>
                <div className="panel-head">
                  <h2>{task.description || task.input || task.id}</h2>
                  <span className="status-chip idle">{task.state || 'unknown'}</span>
                </div>
                <div className="panel-body">
                  <p className="muted">{[task.mode, formatStamp(task.created_at)].filter(Boolean).join(' · ')}</p>
                  <div className="panel-actions">
                    <button className="ghost" type="button" onClick={() => void toggleLegacy(task.id)}>{open ? '收起' : '详情'}</button>
                    {running ? (
                      <button className="ghost" type="button" disabled={cancelling === task.id} onClick={() => void cancel(task.id, true)}>取消</button>
                    ) : null}
                  </div>
                  {open ? (
                    <div className="task-detail">
                      {!legacyDetail ? <p className="muted">正在读取…</p> : null}
                      {shown.sub_tasks?.length ? (
                        <ul className="task-tree">
                          {shown.sub_tasks.map((sub, index) => (
                            <li key={sub.id || index}>{sub.description || sub.id} <small className="muted">{sub.state}</small></li>
                          ))}
                        </ul>
                      ) : null}
                      {shown.result ? <pre className="runtime-preview">{shown.result}</pre> : null}
                    </div>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}
