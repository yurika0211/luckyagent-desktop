import { useEffect, useState } from 'react';
import type { CronJob, CronListResponse } from '../types';
import { errorFrom, formatStamp, type FetchRuntime, type PushActivity } from '../api';
import { cronExecutions, type CronExecution } from '../lhApi';

type CronProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
  sessionId: string;
};

export function Cron({ fetchRuntime, pushActivity, sessionId }: CronProps) {
  const [jobs, setJobs] = useState<CronJob[]>([]);
  const [running, setRunning] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [showCreate, setShowCreate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState('');
  const [name, setName] = useState('');
  const [schedule, setSchedule] = useState('每天 09:00');
  const [command, setCommand] = useState('');
  const [description, setDescription] = useState('');
  const [historyOpen, setHistoryOpen] = useState('');
  const [history, setHistory] = useState<CronExecution[] | null>(null);
  const [historyError, setHistoryError] = useState('');

  // Android CronDetail: GET /v1/cron/results/tasks/{id}/executions.
  async function toggleHistory(id: string) {
    if (historyOpen === id) {
      setHistoryOpen('');
      return;
    }
    setHistoryOpen(id);
    setHistory(null);
    setHistoryError('');
    try {
      const payload = await cronExecutions(fetchRuntime, id);
      setHistory(payload.executions || []);
    } catch (err) {
      setHistory([]);
      setHistoryError(String(err));
    }
  }

  async function loadJobs() {
    setLoading(true);
    setError('');
    try {
      const response = await fetchRuntime('/v1/cron');
      if (!response.ok) throw new Error(await errorFrom(response, 'cron'));
      const payload = (await response.json()) as CronListResponse;
      setJobs(payload.jobs || []);
      setRunning(Boolean(payload.running));
    } catch (err) {
      setError(String(err));
      pushActivity('error', '定时不可用', String(err));
    } finally {
      setLoading(false);
    }
  }

  async function createJob() {
    const trimmedSchedule = schedule.trim();
    const trimmedCommand = command.trim();
    if (!trimmedSchedule || !trimmedCommand) return;
    setBusy('create');
    setError('');
    try {
      const response = await fetchRuntime('/v1/cron', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim(),
          schedule: trimmedSchedule,
          mode: 'agent',
          command: trimmedCommand,
          metadata: sessionId.trim()
            ? { session_id: sessionId.trim(), platform: 'desktop' }
            : { platform: 'desktop' },
        }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, 'create cron'));
      setShowCreate(false);
      setName('');
      setCommand('');
      setDescription('');
      pushActivity('socket', '已创建定时', trimmedSchedule);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      pushActivity('error', '创建定时失败', String(err));
    } finally {
      setBusy('');
    }
  }

  async function act(id: string, action: 'pause' | 'resume') {
    setBusy(`${id}:${action}`);
    setError('');
    try {
      const response = await fetchRuntime(`/v1/cron/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      if (!response.ok) throw new Error(await errorFrom(response, action));
      await loadJobs();
    } catch (err) {
      setError(String(err));
      pushActivity('error', action === 'pause' ? '暂停定时失败' : '恢复定时失败', String(err));
    } finally {
      setBusy('');
    }
  }

  async function remove(id: string) {
    setBusy(`${id}:delete`);
    setError('');
    try {
      const response = await fetchRuntime(`/v1/cron/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!response.ok) throw new Error(await errorFrom(response, 'delete cron'));
      setConfirmDelete('');
      pushActivity('socket', '已删除定时', id);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      pushActivity('error', '删除定时失败', String(err));
    } finally {
      setBusy('');
    }
  }

  useEffect(() => {
    void loadJobs();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="runtime-page">
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">运行时</span>
          <h2>定时</h2>
          <p className="settings-desc">
            {running ? `调度运行中 · ${jobs.length} 个任务` : `调度已停止 · ${jobs.length} 个任务`}。
            创建、暂停和删除走与安卓相同的 `/v1/cron`。返回 405 表示这个服务只能列出任务。
          </p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => setShowCreate((prev) => !prev)}>
            {showCreate ? '取消' : '新建定时'}
          </button>
          <button className="ghost" type="button" onClick={() => void loadJobs()} disabled={loading}>
            {loading ? '正在刷新' : '刷新'}
          </button>
        </div>
      </header>

      {error ? <div className="empty-line error-text">{error}</div> : null}

      {showCreate ? (
        <section className="panel">
          <div className="panel-head">
            <h2>新建定时</h2>
          </div>
          <div className="panel-body runtime-form">
            <label className="field">
              <span>名称（可选）</span>
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="早间摘要" />
            </label>
            <label className="field">
              <span>何时发生</span>
              <input value={schedule} onChange={(event) => setSchedule(event.target.value)} placeholder="每天 09:00" />
            </label>
            <label className="field">
              <span>要做的事</span>
              <textarea value={command} onChange={(event) => setCommand(event.target.value)} rows={3} placeholder="提示词或要执行的命令" />
            </label>
            <label className="field">
              <span>备注（可选）</span>
              <input value={description} onChange={(event) => setDescription(event.target.value)} />
            </label>
            <button
              className="ghost"
              type="button"
              onClick={() => void createJob()}
              disabled={busy === 'create' || !schedule.trim() || !command.trim()}
            >
              {busy === 'create' ? '正在创建' : '创建'}
            </button>
          </div>
        </section>
      ) : null}

      {!loading && !jobs.length ? <div className="empty-line">还没有定时任务</div> : null}

      <div className="runtime-list">
        {jobs.map((job) => {
          const paused = (job.status || '').toLowerCase() === 'paused';
          const deleting = confirmDelete === job.id;
          return (
            <article className="panel runtime-card" key={job.id}>
              <div className="panel-head">
                <h2>{job.name || job.id}</h2>
                <span className={`status-chip ${paused ? 'idle' : 'ok'}`}>{job.status || 'unknown'}</span>
              </div>
              <div className="panel-body">
                {job.schedule ? <p className="muted">{job.schedule}</p> : null}
                {job.description ? <p>{job.description}</p> : null}
                <p className="muted">
                  {[
                    job.next_run ? `下次 ${formatStamp(job.next_run)}` : '',
                    job.last_run ? `上次 ${formatStamp(job.last_run)}` : '',
                    `已运行 ${job.run_count ?? 0}`,
                    (job.error_count ?? 0) > 0 ? `错误 ${job.error_count}` : '',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                {job.last_error ? <p className="error-text">{job.last_error}</p> : null}
                <div className="panel-actions">
                  <button
                    className="ghost"
                    type="button"
                    disabled={Boolean(busy)}
                    onClick={() => void act(job.id, paused ? 'resume' : 'pause')}
                  >
                    {paused ? '恢复' : '暂停'}
                  </button>
                  <button className="ghost" type="button" onClick={() => void toggleHistory(job.id)}>
                    {historyOpen === job.id ? '收起记录' : '执行记录'}
                  </button>
                  {deleting ? (
                    <>
                      <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => void remove(job.id)}>
                        确认删除
                      </button>
                      <button className="ghost" type="button" onClick={() => setConfirmDelete('')}>
                        取消
                      </button>
                    </>
                  ) : (
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => setConfirmDelete(job.id)}>
                      删除
                    </button>
                  )}
                </div>
                {historyOpen === job.id ? (
                  <div className="task-detail">
                    {history === null ? <p className="muted">正在读取执行记录…</p> : null}
                    {historyError ? <p className="error-text">{historyError}</p> : null}
                    {history && !history.length && !historyError ? <p className="muted">还没有执行记录</p> : null}
                    <ol className="task-events">
                      {(history || []).map((run, index) => (
                        <li key={run.id || index}>
                          <small className="muted">{formatStamp(run.started_at || run.scheduled_at)}</small> <strong>{run.status || 'unknown'}</strong>
                          {run.error ? <div className="error-text">{run.error}</div> : null}
                          {run.result ? <pre className="runtime-preview">{run.result}</pre> : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
