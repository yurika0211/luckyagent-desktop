// User operations named by issue #10 and the Android chat surface.
// Pure data in, decisions out. The page renders the result.

export interface MessageQuote {
  messageId: string;
  role: string;
  content: string;
}

export function truncateForQuote(content: string, maxChars = 800): string {
  const normalized = content
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .split('\n')
    .map((line) => line.trimEnd().replace(/[ \t]+/g, ' '))
    .join('\n');
  if (normalized.length <= maxChars) return normalized;
  return `${normalized.slice(0, Math.max(1, maxChars)).trimEnd()}…`;
}

export function formatQuoteBlock(role: string, content: string, maxChars = 800): string {
  const label = role.trim() || 'assistant';
  const body = truncateForQuote(content, maxChars);
  const quoted = body
    ? body.split('\n').map((line) => `> ${line.trimEnd()}`).join('\n')
    : '>';
  return `> [引用-${label}]\n${quoted}`;
}

/** Android buildOutboundMessage. A quote alone still ends with the divider. */
export function buildOutboundMessage(userText: string, quote: MessageQuote | null, maxChars = 800): string {
  const text = userText.trim();
  if (!quote) return text;
  const block = formatQuoteBlock(quote.role, quote.content, maxChars);
  if (!text) return `${block}\n>\n> ---`;
  return `${block}\n>\n> ---\n${text}`;
}

export function quoteFromBubble(id: string, role: string, content: string): MessageQuote | null {
  const copy = content.trim();
  if (!copy || !id.trim()) return null;
  const normalized = role.trim().toLowerCase() === 'tool_call' ? 'tool' : (role.trim() || 'assistant');
  return { messageId: id, role: normalized, content: truncateForQuote(copy) };
}

/** A Lucky button must not replace an unsent draft. */
export function composerAfterLuckyCommand(draft: string): string {
  return draft;
}

/** Idle offers 开始收集. Collecting offers 查看 / 提交 / 放弃. */
export function luckyComposerActions(active: boolean): Array<{ command: string; label: string }> {
  if (active) {
    return [
      { command: '/lucky status', label: '查看' },
      { command: '/lucky off', label: '提交' },
      { command: '/lucky cancel', label: '放弃' },
    ];
  }
  return [{ command: '/lucky on', label: '开始收集' }];
}

export function showsLuckyComposer(connected: boolean): boolean {
  return connected;
}

const EFFORTS = ['auto', 'low', 'medium', 'high'] as const;
export type ThinkingEffort = (typeof EFFORTS)[number];

export function nextThinkingEffort(current: string): ThinkingEffort {
  const index = EFFORTS.indexOf(current as ThinkingEffort);
  const at = index < 0 ? 0 : index;
  return EFFORTS[(at + 1) % EFFORTS.length];
}

/** Android LuckyAgentApi.setModelEffort. PUT /api/v1/models/effort. */
export function modelEffortRequest(effort: string): { path: string; body: string } | null {
  const value = effort.trim().toLowerCase();
  if (!EFFORTS.includes(value as ThinkingEffort)) return null;
  return { path: '/v1/models/effort', body: JSON.stringify({ effort: value }) };
}

export interface ApprovalDecision {
  type: 'approval_response';
  approval_id: string;
  decision: 'approve' | 'reject';
}

/** Empty id is not a decision. The page must not send it. */
export function approvalFrame(id: string, decision: 'approve' | 'reject'): ApprovalDecision | null {
  const approvalId = id.trim();
  if (!approvalId) return null;
  if (decision !== 'approve' && decision !== 'reject') return null;
  return { type: 'approval_response', approval_id: approvalId, decision };
}

/** Voice input is a platform gap. Linux WebView has no Android hold-to-talk path. */
export function voiceInputAvailable(): false {
  return false;
}

export type RestartRight = 'owned' | 'attached' | 'none';

export interface RestartPrompt {
  /** Show the dialog. */
  open: boolean;
  /** Only an owned child may be restarted from this window. */
  canRestart: boolean;
  /** Work is still running, so the dialog must say it will be cut off. */
  interrupts: boolean;
  title: string;
  body: string;
}

/**
 * Issue #10: a restart while chat, cron, or a background task is running must
 * say so. An attached lh can only tell the user to restart it themselves.
 */
export function restartPrompt(right: RestartRight, workRunning: boolean): RestartPrompt {
  if (right === 'none') {
    return {
      open: false,
      canRestart: false,
      interrupts: false,
      title: '',
      body: '没有可重启的本机服务。',
    };
  }
  if (right === 'attached') {
    return {
      open: true,
      canRestart: false,
      interrupts: workRunning,
      title: '这不是本窗口拉起的服务',
      body: workRunning
        ? '服务上还有任务在跑。这个窗口没有停止权，请你自己重启它。'
        : '这个窗口没有停止权。需要重启时请你自己操作。',
    };
  }
  return {
    open: true,
    canRestart: true,
    interrupts: workRunning,
    title: workRunning ? '重启会中断正在执行的任务' : '重启本次拉起的服务',
    body: workRunning
      ? '聊天、定时或后台任务还在执行。确认后只重启本窗口拉起的服务，进行中的任务会停。'
      : '确认后只重启本窗口拉起的服务。',
  };
}

/** The page asks the shell. The shell refuses when it does not own the child. */
export function restartRequest(confirmed: boolean, right: RestartRight): { send: boolean } {
  return { send: confirmed && right === 'owned' };
}
