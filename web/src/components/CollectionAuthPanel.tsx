import { useEffect, useState } from 'react';
import {
  COLLECTION_ACTION_BUTTONS,
  DEFAULT_COLLECTION_STATUS,
  buildCollectionSourceRows,
  executeCollectionAction,
  fetchCollectionStatus,
  formatSessionLabel,
  type CollectionAction,
  type CollectionBridge,
  type CollectionStatusReport,
} from '../collectionAuth';

type Props = {
  bridge: CollectionBridge;
  onFeedback: (message: string) => void;
};

export function CollectionAuthPanel({ bridge, onFeedback }: Props) {
  const [status, setStatus] = useState<CollectionStatusReport>(DEFAULT_COLLECTION_STATUS);
  const [busyAction, setBusyAction] = useState<CollectionAction | null>(null);
  const [notice, setNotice] = useState<string>('');

  useEffect(() => {
    let active = true;
    void fetchCollectionStatus(bridge, DEFAULT_COLLECTION_STATUS).then((next) => {
      if (active) setStatus(next);
    });
    return () => {
      active = false;
    };
  }, [bridge]);

  const rows = buildCollectionSourceRows(status);
  const sessionLabel = formatSessionLabel(status.session);

  const handleAction = (action: CollectionAction) => {
    if (busyAction) return;
    setBusyAction(action);
    void executeCollectionAction(bridge, action, status)
      .then((result) => {
        setStatus(result.status);
        setNotice(result.message);
        onFeedback(result.message);
      })
      .finally(() => {
        setBusyAction(null);
      });
  };

  return (
    <section className="collection-auth" aria-label="行为采集授权">
      <div className="collection-auth-head">
        <strong>行为采集授权</strong>
        <span className="collection-session">会话：{sessionLabel}</span>
      </div>
      <div className="collection-source-list">
        {rows.map((row) => (
          <div className="collection-source-row" key={row.id} data-source={row.id}>
            <div className="collection-source-main">
              <span className="collection-source-title">{row.title}</span>
              <span className={`collection-badge ${row.available ? 'is-available' : 'is-unavailable'}`}>
                {row.availabilityLabel}
              </span>
              {row.id === 'own_focus' ? (
                <span className="collection-state">{row.stateLabel}</span>
              ) : null}
            </div>
            {row.reason ? (
              <div className="collection-source-reason">{row.reason}</div>
            ) : null}
          </div>
        ))}
      </div>
      <div className="popover-actions collection-auth-actions">
        {COLLECTION_ACTION_BUTTONS.map((btn) => (
          <button
            key={btn.action}
            className="ghost"
            type="button"
            disabled={busyAction !== null}
            onClick={() => handleAction(btn.action)}
          >
            {btn.label}
          </button>
        ))}
      </div>
      {notice ? <div className="collection-auth-notice">{notice}</div> : null}
    </section>
  );
}
