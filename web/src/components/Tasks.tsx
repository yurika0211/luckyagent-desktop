import { useEffect, useState } from 'react';
import type { BlackboardEntry, BlackboardResponse, TaskListResponse, TaskRecord } from '../types';
import { errorFrom, formatStamp, type FetchRuntime, type PushActivity } from '../api';

type TasksProps = {
  fetchRuntime: FetchRuntime;
  pushActivity: PushActivity;
};

export function Tasks({ fetchRuntime, pushActivity }: TasksProps) {
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [board, setBoard] = useState<BlackboardEntry[]>([]);
  const [boardError, setBoardError] = useState('');
  const [boardLoading, setBoardLoading] = useState(false);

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
      pushActivity('error', 'Tasks unavailable', String(err));
    } finally {
      setLoading(false);
    }
  }

  async function loadBoard(taskId: string) {
    setSelected(taskId);
    setBoardLoading(true);
    setBoardError('');
    try {
      const response = await fetchRuntime(`/v1/agents/blackboard?task_id=${encodeURIComponent(taskId)}`);
      if (!response.ok) throw new Error(await errorFrom(response, 'blackboard'));
      const payload = (await response.json()) as BlackboardResponse;
      setBoard(payload.items || []);
    } catch (err) {
      setBoard([]);
      setBoardError(String(err));
    } finally {
      setBoardLoading(false);
    }
  }

  useEffect(() => {
    void loadTasks();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="runtime-page">
      <header className="page-head">
        <div className="page-head-text">
          <span className="eyebrow">Runtime</span>
          <h2>Tasks</h2>
          <p className="settings-desc">Lists `/v1/tasks`. Opening a row loads that task's blackboard notes.</p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => void loadTasks()} disabled={loading}>
            {loading ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
      </header>

      {error ? <div className="empty-line error-text">{error}</div> : null}
      {!loading && !tasks.length ? <div className="empty-line">No tasks yet</div> : null}

      <div className="runtime-list">
        {tasks.map((task) => {
          const open = selected === task.id;
          return (
            <article className="panel runtime-card" key={task.id}>
              <div className="panel-head">
                <h2>{task.description || task.id}</h2>
                <span className="status-chip idle">{task.status || 'unknown'}</span>
              </div>
              <div className="panel-body">
                <p className="muted">
                  {[task.mode, task.source, task.role, formatStamp(task.created_at)]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
                <div className="panel-actions">
                  <button
                    className="ghost"
                    type="button"
                    onClick={() => {
                      if (open) {
                        setSelected('');
                        setBoard([]);
                        setBoardError('');
                        return;
                      }
                      void loadBoard(task.id);
                    }}
                  >
                    {open ? 'Hide blackboard' : 'Blackboard'}
                  </button>
                </div>
                {open ? (
                  <div className="runtime-board">
                    {boardLoading ? <p className="muted">Loading blackboard…</p> : null}
                    {boardError ? <p className="error-text">{boardError}</p> : null}
                    {!boardLoading && !board.length && !boardError ? <p className="muted">No blackboard notes</p> : null}
                    {board.map((entry) => (
                      <div className="runtime-board-item" key={`${entry.key}-${entry.updated_at || ''}`}>
                        <strong>{entry.key}</strong>
                        <span>{entry.value}</span>
                        <small className="muted">{[entry.author, formatStamp(entry.updated_at)].filter(Boolean).join(' · ')}</small>
                      </div>
                    ))}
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
