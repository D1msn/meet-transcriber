export const CHAT_FONT_MIN = 12;
export const CHAT_FONT_MAX = 24;

export function chatFontSize(value?: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 16;
  return Math.min(CHAT_FONT_MAX, Math.max(CHAT_FONT_MIN, Math.round(value)));
}

export function chatFontStyle(size: number) {
  return { ["--meet-chat-font-size" as string]: `${size}px` };
}
