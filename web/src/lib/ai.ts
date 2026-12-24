// How the household reads what Home AI is (home-ai, GET /api/ai/status).
import type { AIStatus } from './types';

/** home-ai's `provider` as the household reads it; any other text is shown as it is. */
export const AI_PROVIDER: Record<string, string> = { gemini: 'Google Gemini', openai: 'OpenAI', custom: 'eigen server', local: 'lokaal model' };

/** What leaves for a question about the lines of a till receipt (1.4.4). Unknown counts as leaving: the cautious wording. */
export function receiptAIText(st: AIStatus): string {
  if (st.leavesNetwork === false) return 'De winkelnaam en de tekst van deze regels blijven op je eigen netwerk.';
  const provider = st.provider ?? 'een AI-dienst';
  return 'De winkelnaam en de tekst van deze regels gaan naar ' + (AI_PROVIDER[provider] ?? provider) + '. Bedragen niet.';
}
