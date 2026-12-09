import React from 'react'
import { ClaimedRecommendation } from '../proactiveBanner'

interface ProactiveBannerProps {
  items: ClaimedRecommendation[]
  onOpenSession: (rec: ClaimedRecommendation) => void
  onDismiss: (rec: ClaimedRecommendation) => void
}

export const ProactiveBanner: React.FC<ProactiveBannerProps> = ({
  items,
  onOpenSession,
  onDismiss,
}) => {
  if (items.length === 0) return null
  return (
    <div className="proactive-banner-stack" role="region" aria-label="主动推荐">
      {items.map((item) => (
        <div key={item.recommendationId} className="proactive-banner-card">
          <div className="proactive-banner-content">
            <strong>{item.safeTitle}</strong>
            <p>{item.safeSummary}</p>
          </div>
          <div className="proactive-banner-actions">
            <button type="button" onClick={() => onOpenSession(item)}>
              打开原会话
            </button>
            <button type="button" onClick={() => onDismiss(item)}>
              关闭
            </button>
          </div>
        </div>
      ))}
    </div>
  )
}
