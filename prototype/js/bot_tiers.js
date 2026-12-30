export const BOT_LABELS = Object.freeze({
  easy: 'Лёгкий',
  H1: 'Средний (F1)',
  hard: 'Сложный (F1 Макс)'
});
export const BOT_TIERS = Object.freeze(Object.keys(BOT_LABELS));
export const DEFAULT_TIER = 'H1';

export function normalizeBotTag(tag) {
  return BOT_TIERS.includes(tag) ? tag : DEFAULT_TIER;
}
