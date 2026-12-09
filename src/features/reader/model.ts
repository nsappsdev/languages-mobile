import type { ReadingModeSettings } from '@/src/types/domain';
import type { ReaderAsset, ReaderChange, ReaderOccurrence, ReaderText, WordStatus } from './types';

export const wordKey = (releaseId: string, occurrenceId: string) => `${releaseId}:${occurrenceId}`;
export const changeKey = (change: ReaderChange) => `${change.kind}:${change.textReleaseId}:${change.kind === 'word' ? change.occurrenceId : ''}`;
export const meaning = (word: ReaderOccurrence) => (word.learning?.translations.find(t => t.languageCode === 'hy') ?? word.learning?.translations[0])?.translation ?? '';
export const timeLabel = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

export interface PlaybackStep {
  segmentId?: string;
  asset: ReaderAsset;
  channel?: 'narration' | 'drill';
  startSample: number;
  endSample: number;
  occurrenceId?: string;
  narrationSample: number;
  timelineOffset?: number;
  repetition?: { kind: 'word' | 'sentence'; label: string; index: number; total: number };
  pauseBefore?: boolean;
  pauseAfter?: boolean;
  preview?: true;
}

function splitOpeningMarks(gap: string, atStart = false): [string, string] {
  const marks = gap.match(/[\p{Ps}\p{Pi}]+$/u)?.[0];
  if (marks) return [gap.slice(0, -marks.length), marks];
  // A straight quote is ambiguous. Attach it to the next word when it starts
  // the passage or is separated from the previous word by whitespace.
  const quote = gap.match(/(?:^|\s)(["']+)$/u)?.[1];
  if (quote && (atStart || gap.length > quote.length)) return [gap.slice(0, -quote.length), quote];
  return [gap, ''];
}

/** Lay out the complete text as one passage while preserving every source character. */
export function textTokens(text: ReaderText) {
  const occurrences = [...text.occurrences].sort((a, b) => a.charStart - b.charStart);
  if (!occurrences.length) return { prefix: text.text, tokens: [] };
  const [prefix, openingMarks] = splitOpeningMarks(text.text.slice(0, occurrences[0].charStart), true);
  let leading = openingMarks;
  return {
    prefix,
    tokens: occurrences.map((occurrence, index) => {
      const next = occurrences[index + 1];
      const gap = text.text.slice(occurrence.charEnd, next?.charStart ?? text.text.length);
      const [suffix, nextLeading] = next ? splitOpeningMarks(gap) : [gap, ''];
      const token = {
        occurrence,
        leading,
        word: text.text.slice(occurrence.charStart, occurrence.charEnd),
        suffix,
      };
      leading = nextLeading;
      return token;
    }),
  };
}

export const nextUnknownStatus = (status: WordStatus | undefined): WordStatus => status === 'LEARNING' ? 'NEW' : 'LEARNING';

export function activeOccurrence(text: ReaderText, sample: number) {
  return text.occurrences.find(o => sample >= o.startSample && sample < o.endSample)?.id ?? null;
}

export function sentenceStartSample(text: ReaderText, occurrence: ReaderOccurrence) {
  return text.sentences.find(sentence => sentence.id === occurrence.sentenceId)?.startSample
    ?? text.occurrences.find(word => word.sentenceId === occurrence.sentenceId)?.startSample
    ?? 0;
}

export function wordClipSteps(occurrence: ReaderOccurrence): PlaybackStep[] {
  const clip = occurrence.learning?.clip;
  if (!clip?.id || clip.frameCount <= 0) return [];
  return [{ asset: clip, channel: 'drill', startSample: 0, endSample: clip.frameCount,
    narrationSample: occurrence.startSample, occurrenceId: occurrence.id, preview: true }];
}

/** A reading tap plays one published clip, never a repetition plan. */
export function readingTapSteps(text: ReaderText, occurrence: ReaderOccurrence, status?: WordStatus): PlaybackStep[] {
  const clipSteps = status === 'LEARNING' ? wordClipSteps(occurrence) : [];
  if (clipSteps.length) return clipSteps;
  const sentence = text.sentences.find(item => item.id === occurrence.sentenceId);
  if (!sentence || sentence.endSample <= sentence.startSample) return [];
  if (text.narrationSource === 'SENTENCES' || !('id' in text.narration)) {
    return sentence.asset?.id && sentence.asset.frameCount > 0 ? [{ asset: sentence.asset, channel: 'narration', segmentId: sentence.id,
      startSample: 0, endSample: Math.min(sentence.asset.frameCount, sentence.endSample - sentence.startSample),
      narrationSample: sentence.startSample, timelineOffset: sentence.startSample, preview: true }] : [];
  }
  return text.narration.frameCount >= sentence.endSample ? [{ asset: text.narration, channel: 'narration',
    startSample: sentence.startSample, endSample: sentence.endSample, narrationSample: sentence.startSample, preview: true }] : [];
}

// Keep the server's existing settings key for the Reading button.
export const READING_MODE_ID = 'deep_learning';

export function buildPlayback(text: ReaderText, mode: ReadingModeSettings, states: Record<string, WordStatus>, startSample = 0): PlaybackStep[] {
  if (mode.id === READING_MODE_ID) return [];
  const narration = (start: number, end: number): PlaybackStep[] => {
    if (end <= start) return [];
    if ('id' in text.narration) return [{ asset: text.narration, channel: 'narration', startSample: start, endSample: end, narrationSample: start }];
    return text.sentences.flatMap(sentence => {
      const first = Math.max(start, sentence.startSample), last = Math.min(end, sentence.endSample);
      if (last <= first) return [];
      if (!sentence.asset) throw new Error('Sentence recording is missing. Download this lesson again.');
      return [{ asset: sentence.asset, segmentId: sentence.id, channel: 'narration' as const, startSample: first - sentence.startSample,
        endSample: last - sentence.startSample, narrationSample: first, timelineOffset: sentence.startSample }];
    });
  };
  if (mode.id === 'introduction') return narration(startSample, text.narration.frameCount);
  const steps: PlaybackStep[] = [];
  const unknown = text.occurrences.filter(o => o.learning && states[wordKey(text.textReleaseId, o.id)] === 'LEARNING');
  const sentenceRanges = new Map(text.narrationSource === 'SENTENCES'
    ? text.sentences.map(sentence => [sentence.id, sentence]) : []);
  const lastWordBySentence = new Map(text.occurrences.map(o => [o.sentenceId, o.id]));
  // Character starts can land inside the first consonant. Keep the preceding
  // gap in isolated replays so the word's onset is not clipped.
  const wordStarts = new Map(text.occurrences.map((o, index) => [o.id,
    Math.max(sentenceRanges.get(o.sentenceId)?.startSample ?? 0,
      index === 0 ? 0 : Math.min(o.startSample, text.occurrences[index - 1].endSample)),
  ]));
  const wordCount = Math.max(1, Math.min(20, mode.unknownWordRepetitions ?? 5));
  let cursor = startSample;
  for (const occurrence of unknown) {
    if (occurrence.endSample <= cursor || occurrence.startSample >= text.narration.frameCount || occurrence.endSample > text.narration.frameCount) continue;
    const wordStart = wordStarts.get(occurrence.id)!;
    // Hear the complete word naturally before inserting its practice plays.
    // Published clip bounds include speech tails beyond character timestamps.
    // Resume at this same end boundary so context is neither skipped nor read
    // a second time, and the following word's onset stays after the drill.
    const sentence = sentenceRanges.get(occurrence.sentenceId);
    const wordEnd = Math.min(occurrence.learning!.cutEndSample, sentence?.endSample ?? text.narration.frameCount);
    // Finish the sentence's natural tail before drilling its last word.
    // The drill keeps its original cut, and the next track can trim its lead-in.
    const handoff = sentence && lastWordBySentence.get(sentence.id) === occurrence.id
      ? sentence.endSample
      : wordEnd;
    if (cursor < handoff) steps.push(...narration(cursor, handoff));
    // Sentence lessons replay the original occurrence, including its lead-in,
    // even when an older publication contains separately generated word audio.
    // This preserves the exact voice, emphasis and pronunciation heard in context.
    for (let i = 0; i < wordCount; i++) {
      const shared = 'id' in text.narration && occurrence.learning!.clipSource === 'VOCABULARY';
      const source = shared ? [{ asset: occurrence.learning!.clip, startSample: 0, endSample: occurrence.learning!.clip.frameCount }]
        : narration(wordStart, wordEnd);
      steps.push(...source.map(step => ({ ...step, channel: 'drill' as const,
        occurrenceId: occurrence.id, narrationSample: handoff,
        repetition: { kind: 'word' as const, label: occurrence.text, index: i + 1, total: wordCount },
        pauseBefore: i === 0,
        pauseAfter: true })));
    }
    cursor = handoff;
  }
  if (cursor < text.narration.frameCount) steps.push(...narration(cursor, text.narration.frameCount));
  return steps;
}

export const DEFAULT_MODES: ReadingModeSettings[] = [
  { id: 'introduction', displayName: 'Listen', enabled: true, order: 0 },
  { id: 'teaching', displayName: 'Practice', enabled: true, order: 1, unknownWordRepetitions: 5 },
  { id: READING_MODE_ID, displayName: 'Reading', enabled: true, order: 2 },
];
