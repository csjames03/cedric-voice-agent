import { GoogleGenAI } from '@google/genai';

export interface ModelInfo {
  name: string;
  displayName: string;
  actions: string[];
}

/** Every model this API key can use, with its supported actions. */
export async function listModels(apiKey: string): Promise<ModelInfo[]> {
  const ai = new GoogleGenAI({ apiKey, httpOptions: { apiVersion: 'v1beta' } });
  const pager = await ai.models.list({ config: { pageSize: 100 } });
  const out: ModelInfo[] = [];
  for await (const m of pager) {
    out.push({
      name: (m.name ?? '').replace(/^models\//, ''),
      displayName: m.displayName ?? '',
      actions: m.supportedActions ?? [],
    });
  }
  return out;
}

/** Live (speech-to-speech) models are the ones that support the bidirectional streaming method. */
// Some keys' model lists don't tag Live models with the action, so also go by the name.
export const isLiveModel = (m: ModelInfo) =>
  m.actions.includes('bidiGenerateContent') || /(^|-)live(-|$)|native-audio/i.test(m.name);

/**
 * Picks the best general-purpose Live model from what the key can use: a conversational voice model, not a
 * translation, transcription, music or async-only "extended thinking" variant (our tools must be blocking).
 * Stable beats preview; newer versions beat older.
 */
export function pickLiveModel(models: ModelInfo[], exclude: string[] = []): string | null {
  const unsuitable = /translate|transcribe|music|extended-thinking|tts|image|embedding/i;
  const version = (n: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  const candidates = models
    .filter(isLiveModel)
    .map((m) => m.name)
    .filter((n) => !unsuitable.test(n) && !exclude.includes(n));
  candidates.sort((a, b) => {
    const pa = /preview|exp/i.test(a) ? 1 : 0;
    const pb = /preview|exp/i.test(b) ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return version(b) - version(a);
  });
  return candidates[0] ?? null;
}

/** Best general text model with generateContent: a Flash model (fast enough for a live agent), stable first, newest first. */
export function pickTextModel(models: ModelInfo[], exclude: string[] = []): string | null {
  const unsuitable = /live|tts|image|embedding|audio|transcribe|translate|vision|aqa|learnlm|gemma/i;
  const version = (n: string) => Number(/gemini-(\d+(?:\.\d+)?)/.exec(n)?.[1] ?? 0);
  const candidates = models
    .filter((m) => m.actions.includes('generateContent'))
    .map((m) => m.name)
    .filter((n) => /^gemini-/.test(n) && /flash/i.test(n) && !unsuitable.test(n) && !exclude.includes(n));
  candidates.sort((a, b) => {
    const pa = /preview|exp|lite/i.test(a) ? 1 : 0;
    const pb = /preview|exp|lite/i.test(b) ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return version(b) - version(a);
  });
  return candidates[0] ?? null;
}

/** Live model IDs to try when a key's model list doesn't include them (the list can omit Live models). */
export const KNOWN_LIVE_MODELS = [
  'gemini-3.8-live',
  'gemini-3-flash-live',
  'gemini-3.1-flash-live-preview',
  'gemini-2.5-flash-native-audio-preview-12-2025',
  'gemini-2.5-flash-native-audio-dialog',
];
