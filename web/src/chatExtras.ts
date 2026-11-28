// Pure chat helpers ported from Android AppViewModel.kt (@1d3b991).

type CompactLike = {
  pre_token_estimate?: number | null;
  post_token_estimate?: number | null;
  dropped_messages?: number | null;
  summary_source?: string | null;
  display?: { subtitle?: string | null; message?: string | null } | null;
};

export function compactTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
  return String(n);
}

/** AppViewModel.compactResultLine. */
export function compactResultLine(title: string, body: CompactLike): string {
  const parts: string[] = [];
  if (body.pre_token_estimate != null && body.post_token_estimate != null) {
    parts.push(`${compactTokens(body.pre_token_estimate)} → ${compactTokens(body.post_token_estimate)}`);
  }
  if (body.dropped_messages != null) parts.push(`去掉 ${body.dropped_messages} 条`);
  if (body.summary_source?.trim()) parts.push(body.summary_source.trim());
  const detail = body.display?.message?.trim() || parts.join(' · ') || body.display?.subtitle?.trim() || '';
  return detail ? `已压缩「${title}」 · ${detail}` : `已压缩「${title}」`;
}

/** AppViewModel.personaNameFromPrompt, used when /soul has no name. */
export function personaName(name: string | null | undefined, prompt: string | null | undefined): string {
  const direct = (name || '').trim();
  if (direct) return direct;
  const text = prompt || '';
  const identity = /^-\s*Name:\s*([^\n（(]+)/m.exec(text)?.[1]?.trim();
  if (identity) return identity;
  return /\*\*([^*\n（(]+)/.exec(text)?.[1]?.trim() || '';
}
