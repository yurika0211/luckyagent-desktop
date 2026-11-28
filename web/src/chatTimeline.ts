/**
 * Chat-home process fold. Mirrors the Android phone chat home on
 * luckyagent-android origin/main 3261dd7 (ChatScreen.kt ProcessTimeline,
 * ThinkingSheet, buildTimeline, outerProcessLabel).
 *
 * A turn's reasoning and tool steps collapse into one row. The row opens a
 * panel that lists every step. The fold yields once the assistant answer of
 * that turn arrives, so finished thinking does not stay expanded in the thread.
 */

export type TimelineRole = 'user' | 'assistant' | 'reasoning' | 'tool_call' | 'system' | 'error' | 'tool';

export type TimelineMessage = {
  id: string;
  role: TimelineRole | string;
  title?: string;
  body?: string;
  meta?: string;
  attachments?: Array<{ type: 'image' | 'file'; name: string; url: string }>;
  /** True once a reasoning step has real model text, not a status placeholder. */
  reasoningHasContent?: boolean;
  round?: number;
  createdAt?: string;
  usage?: import('./messageMeta').TokenUsage;
  /** OpenUI tree hung under this answer. */
  openUi?: import('./openui').OpenUiTree;
  tool?: {
    name?: string;
    args?: string;
    output?: string;
    done?: boolean;
    success?: boolean;
  };
};

export type TimelineItem =
  | { kind: 'message'; id: string; message: TimelineMessage }
  | { kind: 'process'; id: string; steps: TimelineMessage[] };

export type ProcessLabelInput = {
  steps: TimelineMessage[];
  responding: boolean;
  /** One-line live summary for the fold that owns the open turn. */
  liveSummary?: string;
  /** End state shown after the turn stops: 已取消, 请求失败, 回复超时. */
  processNotice?: string;
  /** True only for the latest fold of the current turn. */
  ownsTurn?: boolean;
};

const END_NOTICES = new Set(['已取消', '请求失败', '回复超时']);

export function isTurnStatusPlaceholder(step: TimelineMessage): boolean {
  return step.role === 'reasoning' && !step.reasoningHasContent && !String(step.body || '').trim();
}

/** A placeholder is hidden once the same fold already has a real step. */
export function visibleProcessSteps(steps: TimelineMessage[]): TimelineMessage[] {
  if (steps.some((step) => !isTurnStatusPlaceholder(step))) {
    return steps.filter((step) => !isTurnStatusPlaceholder(step));
  }
  return steps;
}

function isProcessStep(message: TimelineMessage): boolean {
  return message.role === 'reasoning' || message.role === 'tool_call';
}

function isAssistantAnswer(message: TimelineMessage): boolean {
  return message.role === 'assistant';
}

/**
 * Assistant text that the turn continued past (more reasoning or tool steps
 * follow before the next user message). Android marks these bubbles
 * isIntermediate (ChatHistory.kt: assistant with tool calls; AppViewModel
 * foldAssistantRound) and folds them with the steps, so only the final
 * answer of a turn stays in the thread.
 */
export function intermediateAssistantIds(messages: TimelineMessage[]): Set<string> {
  const ids = new Set<string>();
  let laterStep = false;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if (message.role === 'user') laterStep = false;
    else if (isProcessStep(message)) laterStep = true;
    else if (isAssistantAnswer(message) && laterStep) ids.add(message.id);
  }
  return ids;
}

/**
 * Group reasoning, tool steps and intermediate assistant text that sit
 * between a user turn and its final answer. A following user message starts
 * a new fold.
 */
export function buildChatTimeline(messages: TimelineMessage[]): TimelineItem[] {
  const items: TimelineItem[] = [];
  let steps: TimelineMessage[] = [];
  let fold = 0;
  const intermediate = intermediateAssistantIds(messages);

  const flush = () => {
    const visible = visibleProcessSteps(steps);
    if (visible.length) {
      fold += 1;
      items.push({ kind: 'process', id: `process-${fold}-${visible[0].id}`, steps: visible });
    }
    steps = [];
  };

  messages.forEach((message) => {
    if (isProcessStep(message) || intermediate.has(message.id)) {
      steps.push(message);
      return;
    }
    if (message.role === 'user' || isAssistantAnswer(message)) flush();
    items.push({ kind: 'message', id: message.id, message });
  });
  flush();
  return items;
}

/**
 * Label on the collapsed row. A running turn prefers the live summary, then
 * 执行中 / 正在思考. A finished turn says how many steps it took, unless the
 * runtime ended it with cancel, failure, or timeout.
 */
export function processFoldLabel(input: ProcessLabelInput): string {
  const steps = visibleProcessSteps(input.steps);
  const summary = input.liveSummary?.trim().split(/\r?\n/).find((line) => line.trim())?.trim().slice(0, 160);
  if (input.responding && input.ownsTurn !== false && summary) return summary;
  if (steps.length && steps.every((step) => step.role === 'reasoning' && isTurnStatusPlaceholder(step))) {
    return '正在思考';
  }
  if (input.responding && steps.some((step) => step.role === 'tool_call' && step.tool?.done === false)) {
    return '执行中';
  }
  const notice = input.processNotice?.trim();
  if (!input.responding && input.ownsTurn !== false && notice && END_NOTICES.has(notice)) return notice;
  const count = steps.filter((step) => !isTurnStatusPlaceholder(step)).length;
  return `思考了 ${count} 步`;
}

export function thinkingPanelTitle(steps: TimelineMessage[]): string {
  return `思考了 ${visibleProcessSteps(steps).length} 步`;
}

/**
 * Latest reasoning body that may sit outside the fold. Android hides it once
 * the assistant answer arrives, and also when an earlier round is not the
 * latest content round. The panel still receives every round.
 */
export function exposedReasoning(steps: TimelineMessage[], yielded: boolean): TimelineMessage | null {
  if (yielded) return null;
  const visible = visibleProcessSteps(steps);
  const latest = [...visible].reverse().find((step) => (
    step.role === 'reasoning' && step.reasoningHasContent && String(step.body || '').trim()
  ));
  if (!latest) return null;
  const round = latest.round;
  const earlier = visible.some((step) => (
    step.role === 'reasoning' &&
    step.id !== latest.id &&
    step.reasoningHasContent &&
    String(step.body || '').trim() &&
    step.round != null &&
    round != null &&
    step.round > round
  ));
  return earlier ? null : latest;
}
