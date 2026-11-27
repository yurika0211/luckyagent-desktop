export interface ChatOutboundFrame {
  type: 'chat';
  id: string;
  data: {
    message: string;
    stream: true;
    max_iterations: 0;
    attachments?: unknown[];
  };
}

export function createChatRequestId(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') {
    return `outbound-${cryptoApi.randomUUID()}`;
  }
  return `outbound-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

// One id per send action. Callers must pass the id created for that action.
// max_iterations 0 matches the Android ChatOutboundData default and lets lh
// apply its own loop profile.
export function buildChatOutboundFrame(
  message: string,
  id: string,
  attachments?: unknown[],
): ChatOutboundFrame {
  const requestId = id.trim();
  if (!requestId) throw new Error('chat request id is empty');
  return {
    type: 'chat',
    id: requestId,
    data: {
      message,
      stream: true,
      max_iterations: 0,
      attachments: attachments && attachments.length > 0 ? attachments : undefined,
    },
  };
}
