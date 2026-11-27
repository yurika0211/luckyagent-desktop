import { useEffect, useState } from 'react';
import type { AutonomyDashboardResponse, AutonomyTaskSummary } from '../types';
import { errorFrom, formatStamp, type FetchRuntime, type PushActivity } from '../api';
import { getAutonomyTask, type AutonomyTaskDetail } from '../lhApi';

type BackgroundProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
};

export function Background({ fetchRuntime, pushActivity }: BackgroundProps) {
  const [dashboard, setDashboard] = useState<AutonomyDashboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [openId, setOpenId] = useState('');
  const [detail, setDetail] = useState<AutonomyTaskDetail | null>(null);
  const [detailError, setDetailError] = useState('');

  // Android BackgroundTaskDetail: GET /v1/autonomy/tasks/{id}.
  async function toggleDetail(id: string) {
    if (openId === id) {
      setOpenId('');
      return;
    }
    setOpenId(id);
    setDetail(null);
    setDetailError('');
    try {
      const payload = await getAutonomyTask(fetchRuntime, id);
      setDetail(payload.task || null);
    } catch (err) {
      setDetailError(String(err));
    }
  }

  async function loadDashboard() {
    setLoading(true);
    setError('');
    try {
      const response = await fetchRuntime('/v1/autonomy/dashboard?limit=200');
      if (!response.ok) throw new Error(await errorFrom(response, 'autonomy dashboard'));
      setDashboard((await response.json()) as AutonomyDashboardResponse);
    } catch (err) {
      setError(String(err));
      pushActivity('error', '后台不可用', String(err));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadDashboard();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const tasks: AutonomyTaskSummary[] = dashboard?.tasks || [];
  const queue = dashboard?.queue;
  const pool = dashboard?.pool;

  return (
    <div className="runtime-page">
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">运行时</span>
          <h2>多 agent 画布</h2>
          <p className="settings-desc">
            只读查看 `/v1/autonomy/dashboard`。工作者和排队项在电脑上，不在这个窗口里。
          </p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadDashboard()} disabled={loading}>
            {loading ? '正在刷新' : '刷新'}
          </button>
        </div>
      </header>

      {error ? <div className="empty-line error-text">{error}</div> : null}

      {dashboard ? (
        <section className="panel">
          <div className="panel-head">
            <h2>池</h2>
            <span className={`status-chip ${dashboard.started ? 'ok' : 'idle'}`}>
              {dashboard.started ? '运行中' : '已停止'}
            </span>
          </div>
          <div className="panel-body runtime-metrics">
            <span>就绪 {queue?.ready ?? 0}</span>
            <span>运行中 {queue?.in_progress ?? 0}</span>
            <span>阻塞 {queue?.blocked ?? 0}</span>
            <span>完成 {queue?.done ?? 0}</span>
            <span>
              工作者 {pool?.busy_workers ?? 0}/{pool?.worker_count ?? 0}
            </span>
            <span>空闲 {pool?.idle_workers ?? 0}</span>
            {dashboard.last_heartbeat ? <span>心跳 {formatStamp(dashboard.last_heartbeat)}</span> : null}
          </div>
        </section>
      ) : null}

      {!loading && dashboard && !tasks.length ? <div className="empty-line">还没有后台任务</div> : null}

      <div className="runtime-list">
        {tasks.map((task) => (
          <article className="panel runtime-card" key={task.id}>
            <div className="panel-head">
              <h2>{task.title || task.id}</h2>
              <span className="status-chip idle">{task.state || 'unknown'}</span>
            </div>
            <div className="panel-body">
              {task.description ? <p>{task.description}</p> : null}
              <p className="muted">
                {[task.priority, task.assigned_to, formatStamp(task.updated_at || task.created_at)]
                  .filter(Boolean)
                  .join(' · ')}
              </p>
              {task.result_preview ? <pre className="runtime-preview">{task.result_preview}</pre> : null}
              {task.error ? <p className="error-text">{task.error}</p> : null}
              <div className="panel-actions">
                <button className="ghost" type="button" onClick={() => void toggleDetail(task.id)}>{openId === task.id ? '收起' : '详情'}</button>
              </div>
              {openId === task.id ? (
                <div className="task-detail">
                  {!detail && !detailError ? <p className="muted">正在读取…</p> : null}
                  {detailError ? <p className="error-text">{detailError}</p> : null}
                  {detail ? (
                    <>
                      {[
                        ['角色', detail.role],
                        ['尝试', detail.attempts],
                        ['重试', detail.retries],
                        ['续跑', detail.continuations],
                        ['已验证', detail.verified == null ? null : detail.verified ? '是' : '否'],
                        ['阻塞原因', detail.block_reason],
                        ['执行会话', detail.execution_session_id],
                        ['标签', detail.tags?.join('、')],
                      ]
                        .filter(([, value]) => value !== null && value !== undefined && value !== '')
                        .map(([label, value]) => (
                          <div className="context-row" key={String(label)}><span>{label}</span><span>{String(value)}</span></div>
                        ))}
                      {detail.verification ? <pre className="runtime-preview">{detail.verification}</pre> : null}
                    </>
                  ) : null}
                </div>
              ) : null}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
