/**
 * Window-width layout rules. Mirrors the Android tablet logic on
 * luckyagent-android origin/main 1d3b991:
 * - LuckyAgentAppRoot.kt: the navigation rail appears at 700dp and above,
 *   when the rail still leaves 420dp for content. Content is capped at 1440dp.
 *   The desktop rail is icon-only and narrower than Android's 88dp labelled rail.
 * - ChatScreen.kt: the 304dp session pane stays fixed at 900dp and above,
 *   when chat still keeps 420dp beside the rail and the pane.
 * Narrower windows open navigation and sessions as full pages over the content.
 */

export const RAIL_WIDTH = 64;
export const SESSION_PANE_WIDTH = 304;
export const MIN_MAIN_WIDTH = 420;
export const MAX_CONTENT_WIDTH = 1440;

export type ShellLayout = {
  /** True when navigation shows as a fixed rail on the left. */
  rail: boolean;
  /** True when the chat session list can stay fixed beside the chat. */
  sessionPane: boolean;
};

export function shellLayout(width: number): ShellLayout {
  const rail = width >= 700 && width >= RAIL_WIDTH + MIN_MAIN_WIDTH;
  const sessionPane = width >= 900 && width - SESSION_PANE_WIDTH - (rail ? RAIL_WIDTH : 0) >= MIN_MAIN_WIDTH;
  return { rail, sessionPane };
}
