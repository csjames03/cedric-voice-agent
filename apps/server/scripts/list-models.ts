/**
 * Lists the Gemini models your API key can use and which one the voice agent would pick.
 *   pnpm models
 */
import { config } from '../src/config.js';
import { GoogleGenAI, Modality } from '@google/genai';
import { isLiveModel, KNOWN_LIVE_MODELS, listModels, pickLiveModel } from '../src/voice/liveModels.js';

if (!config.geminiApiKey) {
  console.error('Set GEMINI_API_KEY in .env first.');
  process.exit(1);
}
const models = await listModels(config.geminiApiKey);
const live = models.filter(isLiveModel);
console.log(`Your key can use ${models.length} models.\n\nLive (voice) models:`);
for (const m of live) console.log(`  ${m.name}   (${m.displayName})`);
if (!live.length) console.log('  none: this key has no Live API access');
console.log('\nText models with generateContent (first 15):');
for (const m of models.filter((x) => x.actions.includes('generateContent')).slice(0, 15))
  console.log(`  ${m.name}`);
console.log(
  `\nConfigured: GEMINI_LIVE_MODEL=${config.geminiLiveModel}, GEMINI_TEXT_MODEL=${config.geminiTextModel}`,
);
console.log(`The agent would pick for voice: ${pickLiveModel(models) ?? '(none available)'}`);

// Probe: can we actually open a Live session? Tries each listed Live model on both API versions.
const probe = async (model: string, apiVersion: string) => {
  const ai = new GoogleGenAI({ apiKey: config.geminiApiKey, httpOptions: { apiVersion } });
  try {
    const s = await ai.live.connect({
      model,
      config: { responseModalities: [Modality.AUDIO] },
      callbacks: { onmessage() {} },
    });
    s.close();
    return 'OK';
  } catch (e) {
    return (e instanceof Error ? e.message : String(e))
      .replace(/^.*?(Unexpected server response: \d+|\d{3}).*$/s, '$1')
      .slice(0, 80);
  }
};
// The configured model, anything that looks like Live, plus known Live model names (the list may omit them).
const toProbe = [
  ...new Set([config.geminiLiveModel, ...live.map((m) => m.name), ...KNOWN_LIVE_MODELS]),
].slice(0, 10);
console.log('\nLive connection test:');
for (const m of toProbe) {
  for (const v of ['v1beta', 'v1alpha']) console.log(`  ${m.padEnd(48)} ${v.padEnd(8)} ${await probe(m, v)}`);
}
