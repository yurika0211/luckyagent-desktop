import { useEffect, useState } from 'react';
import type { AutonomyDashboardResponse, AutonomyTaskSummary } from '../types';
import { errorFrom, formatStamp, type FetchRuntime, type PushActivity } from '../api';

type BackgroundProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
};

export function Background({ fetchRuntime, pushActivity }: BackgroundProps) {
  const [dashboard, setDashboard] = useState<AutonomyDashboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  async function loadDashboard() {
    setLoading(true);
    setError('');
    try {
      const response = await fetchRuntime('/v1/autonomy/dashboard?limit=200');
      if (!response.ok) throw new Error(await errorFrom(response, 'autonomy dashboard'));
      setDashboard((await response.json()) as AutonomyDashboardResponse);
    } catch (err) {
      setError(String(err));
      pushActivity('error', 'Background unavailable', String(err));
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
          <span className="eyebrow">Runtime</span>
          <h2>Background</h2>
          <p className="settings-desc">
            Read-only view of `/v1/autonomy/dashboard`. Workers and queued items live on the computer, not in this window.
          </p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadDashboard()} disabled={loading}>
            {loading ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
      </header>

      {error ? <div className="empty-line error-text">{error}</div> : null}

      {dashboard ? (
        <section className="panel">
          <div className="panel-head">
            <h2>Pool</h2>
            <span className={`status-chip ${dashboard.started ? 'ok' : 'idle'}`}>
              {dashboard.started ? 'running' : 'stopped'}
            </span>
          </div>
          <div className="panel-body runtime-metrics">
            <span>Ready {queue?.ready ?? 0}</span>
            <span>Running {queue?.in_progress ?? 0}</span>
            <span>Blocked {queue?.blocked ?? 0}</span>
            <span>Done {queue?.done ?? 0}</span>
            <span>
              Workers {pool?.busy_workers ?? 0}/{pool?.worker_count ?? 0}
            </span>
            <span>Idle {pool?.idle_workers ?? 0}</span>
            {dashboard.last_heartbeat ? <span>Heartbeat {formatStamp(dashboard.last_heartbeat)}</span> : null}
          </div>
        </section>
      ) : null}

      {!loading && dashboard && !tasks.length ? <div className="empty-line">No background items</div> : null}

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
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}
