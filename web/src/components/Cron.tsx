import { useEffect, useState } from 'react';
import type { CronJob, CronListResponse } from '../types';
import { errorFrom, formatStamp, type FetchRuntime, type PushActivity } from '../api';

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
      pushActivity('error', 'Cron unavailable', String(err));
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
      pushActivity('socket', 'Cron job created', trimmedSchedule);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      pushActivity('error', 'Create cron failed', String(err));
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
      pushActivity('error', `${action} cron failed`, String(err));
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
      pushActivity('socket', 'Cron job deleted', id);
      await loadJobs();
    } catch (err) {
      setError(String(err));
      pushActivity('error', 'Delete cron failed', String(err));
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
          <span className="eyebrow">Runtime</span>
          <h2>Cron</h2>
          <p className="settings-desc">
            {running ? `Scheduler running · ${jobs.length} jobs` : `Scheduler stopped · ${jobs.length} jobs`}.
            Create / pause / delete use the same `/v1/cron` paths as Android. A 405 means this runtime only lists jobs.
          </p>
        </div>
        <div className="panel-actions">
          <button className="ghost" type="button" onClick={() => setShowCreate((prev) => !prev)}>
            {showCreate ? 'Cancel' : 'New job'}
          </button>
          <button className="ghost" type="button" onClick={() => void loadJobs()} disabled={loading}>
            {loading ? 'Refreshing' : 'Refresh'}
          </button>
        </div>
      </header>

      {error ? <div className="empty-line error-text">{error}</div> : null}

      {showCreate ? (
        <section className="panel">
          <div className="panel-head">
            <h2>New cron job</h2>
          </div>
          <div className="panel-body runtime-form">
            <label className="field">
              <span>Name</span>
              <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Morning recap" />
            </label>
            <label className="field">
              <span>Schedule</span>
              <input value={schedule} onChange={(event) => setSchedule(event.target.value)} placeholder="每天 09:00" />
            </label>
            <label className="field">
              <span>Command</span>
              <textarea value={command} onChange={(event) => setCommand(event.target.value)} rows={3} placeholder="Prompt or shell command" />
            </label>
            <label className="field">
              <span>Description</span>
              <input value={description} onChange={(event) => setDescription(event.target.value)} />
            </label>
            <button
              className="ghost"
              type="button"
              onClick={() => void createJob()}
              disabled={busy === 'create' || !schedule.trim() || !command.trim()}
            >
              {busy === 'create' ? 'Creating' : 'Create'}
            </button>
          </div>
        </section>
      ) : null}

      {!loading && !jobs.length ? <div className="empty-line">No cron jobs yet</div> : null}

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
                    job.next_run ? `next ${formatStamp(job.next_run)}` : '',
                    job.last_run ? `last ${formatStamp(job.last_run)}` : '',
                    `runs ${job.run_count ?? 0}`,
                    (job.error_count ?? 0) > 0 ? `errors ${job.error_count}` : '',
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
                    {paused ? 'Resume' : 'Pause'}
                  </button>
                  {deleting ? (
                    <>
                      <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => void remove(job.id)}>
                        Confirm delete
                      </button>
                      <button className="ghost" type="button" onClick={() => setConfirmDelete('')}>
                        Cancel
                      </button>
                    </>
                  ) : (
                    <button className="ghost" type="button" disabled={Boolean(busy)} onClick={() => setConfirmDelete(job.id)}>
                      Delete
                    </button>
                  )}
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
