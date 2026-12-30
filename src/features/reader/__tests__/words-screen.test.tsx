import { AppState } from 'react-native';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { apiClient } from '@/src/shared/api/client';
import { WordsScreen } from '../words-screen';
import { saveReaderChanges } from '../state-store';
import { fixture } from '../testing/fixture';
import type { ReaderWord } from '../types';
import type { PlaybackStep } from '../model';

jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  useLocalSearchParams: () => mockParams,
  useFocusEffect: (callback: () => void | (() => void)) => { jest.requireActual<typeof React>('react').useEffect(callback, [callback]); },
}));
jest.mock('@/src/shared/auth/session-context', () => ({ useSession: () => mockSession }));
jest.mock('@/src/shared/api/client', () => ({ apiClient: {
  getWords: jest.fn(), getPublication: jest.fn(async () => ({ manifest: { texts: [jest.requireActual('../testing/fixture').fixture] } })),
} }));
const mockChime = { play: jest.fn(), seekTo: jest.fn(async () => undefined) };
jest.mock('expo-audio', () => ({useAudioPlayer: () => mockChime}));
jest.mock('@/src/shared/ui/screen-container', () => ({ ScreenContainer: ({ children }: { children: React.ReactNode }) => children }));
jest.mock('../use-resource', () => ({ useResource: () => ({ value: mockResource, loading: false, error: null }) }));
jest.mock('../use-playback', () => ({ usePlayback: (...args: unknown[]) => { mockPlaybackArgs(...args); return mockAudio; } }));
jest.mock('../sync-notice', () => ({ SyncNotice: () => null }));
jest.mock('../state-store', () => ({
  pendingReaderChanges: jest.fn(async () => []), flushReaderChanges: jest.fn(async () => undefined),
  saveReaderChanges: jest.fn(async () => undefined), readerTimestamp: () => '2026-12-20T12:00:00.000Z',
}));

const mockSession = { token: 'token', user: { id: 'user' } };
let mockParams: { textReleaseId?: string } = {};
const makeWord = (id: string, index: number, release = 'release-a'): ReaderWord => ({
  publicationId: `pub-${release}`, lessonId: 'lesson', lessonTitle: 'Garden', textReleaseId: release,
  occurrence: { ...fixture.occurrences[index], id, text: id }, sentence: fixture.text, status: 'LEARNING',
});
const mockWords = [makeWord('later', 3), makeWord('first', 1), makeWord('another', 1, 'release-b')];
const mockResource = { words: mockWords, settings: {} };
const mockCancel = jest.fn(), mockPlaybackArgs = jest.fn();
const mockAudio = { playing: false, loading: false, error: null, play: jest.fn(async (_steps: PlaybackStep[]) => undefined),
  stop: jest.fn(), warm: jest.fn(), preload: jest.fn((_plans: PlaybackStep[][]) => mockCancel) };
let renderer: ReactTestRenderer;
const buttons = () => renderer.root.findAll(node => typeof node.props.onPress === 'function');
const button = (label: string) => buttons().find(node => node.props.accessibilityLabel === label)!;
const order = () => buttons().filter(node => /^Play word /.test(node.props.accessibilityLabel ?? '')).map(node => node.props.accessibilityLabel);
const render = () => act(async () => { renderer = create(<WordsScreen />); });
const refresh = () => act(async () => renderer.update(<WordsScreen />));
beforeEach(() => {
  AppState.currentState = 'active';
  jest.clearAllMocks(); mockParams = { textReleaseId: 'release-a' };
  Object.assign(mockAudio, { playing: false, loading: false, error: null });
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(async () => { await act(async () => renderer?.unmount()); jest.useRealTimers(); mockResource.words = mockWords; mockResource.settings = {}; });

it('requires confirmation after reveal and saves all duplicate occurrences together', async () => {
  jest.useFakeTimers();
  const duplicate = makeWord('again', 3);
  const long = 'նրա նյարդերին ազդում էր, նյարդայնացնում էր նրան';
  duplicate.occurrence = { ...duplicate.occurrence, text: 'FIRST', learning: {
    ...duplicate.occurrence.learning!, translations: [{ languageCode: 'hy', translation: long }],
  } };
  mockResource.words = [...mockWords, duplicate];
  await render();
  expect(order()).toEqual(['Play word first', 'Play word later']);
  const meaning = () => renderer.root.findAll(node => node.props.children === `կատու\n${long}`);
  expect(meaning()).toHaveLength(0);
  await act(async () => button('Reveal Armenian translation for first').props.onPress());
  expect(meaning().length).toBeGreaterThan(0);
  expect(meaning()[0].props.numberOfLines).toBeUndefined();
  await act(async () => button('I remember first').props.onPress());
  expect(button('I remember first').props.accessibilityState.selected).toBe(true);
  expect(saveReaderChanges).not.toHaveBeenCalled();
  expect(mockChime.play).toHaveBeenCalledTimes(1);
  expect(mockAudio.play).toHaveBeenCalledTimes(1);
  await act(async () => { jest.advanceTimersByTime(499); });
  expect(button('Sure? first')).toBeUndefined();
  await act(async () => { jest.advanceTimersByTime(1); });
  await act(async () => { jest.advanceTimersByTime(320); });
  await act(async () => button('Sure? first').props.onPress());
  expect(saveReaderChanges).toHaveBeenCalledWith('user', ['first', 'again'].map(occurrenceId =>
    expect.objectContaining({ kind: 'word', occurrenceId, textReleaseId: 'release-a', publicationId: 'pub-release-a', status: 'LEARNED' })));
  expect(button('I remember later').props.disabled).toBe(false);
});

it('plays word then context on a miss and waits for playback before advancing', async () => {
  jest.useFakeTimers();
  await render();
  mockAudio.playing = true;
  await act(async () => button("I don't remember first").props.onPress());
  expect(button("I don't remember first").props.accessibilityState.selected).toBe(true);
  expect(mockAudio.play).toHaveBeenCalledWith([expect.objectContaining({asset: fixture.occurrences[1].learning!.clip})],0,'pub-release-a');
  await act(async () => { jest.advanceTimersByTime(1000); });
  expect(saveReaderChanges).not.toHaveBeenCalled();
  expect(mockAudio.play).toHaveBeenCalledTimes(1);
  mockAudio.playing = false; await refresh();
  mockAudio.playing = true;
  await act(async () => { jest.advanceTimersByTime(180); });
  expect(mockAudio.play).toHaveBeenLastCalledWith([expect.objectContaining({asset: fixture.narration, startSample:0, endSample:900})],0,'pub-release-a');
  expect(saveReaderChanges).not.toHaveBeenCalled();
  mockAudio.playing = false; await refresh();
  expect(saveReaderChanges).toHaveBeenCalledWith('user', [expect.objectContaining({status:'LEARNING'})]);
  expect(button('I remember later').props.disabled).toBe(false);
});

it('opens the full sentence on long press without marking it learned', async () => {
  await render();
  await act(async () => button('Play word first').props.onLongPress());
  expect(renderer.root.findAll(node => node.props.children === fixture.text).length).toBeGreaterThan(0);
  expect(mockAudio.play).toHaveBeenCalledWith([expect.objectContaining({asset:fixture.narration})],0,'pub-release-a');
  expect(saveReaderChanges).not.toHaveBeenCalled();
});

it('moves from the tenth row to a shorter final group', async () => {
  jest.useFakeTimers();
  mockResource.words = Array.from({length:11}, (_,i) => makeWord('item'+i,1));
  await render();
  expect(order()).toHaveLength(10);
  for (let i = 0; i < 10; i++) {
    expect(button('I remember item'+i).props.disabled).toBe(i !== 0);
    expect(button("I don't remember item"+i).props.disabled).toBe(i !== 0);
  }
  for(let i=0;i<10;i++){
    await act(async () => button("I don't remember item"+i).props.onPress());
    await act(async () => { jest.advanceTimersByTime(950); });
  }
  expect(order()).toEqual(['Play word item10']);
  expect(button('I remember item10')).toBeDefined();
});

it('opens in text order, prepares only this text, and resets revealed meanings when shuffled', async () => {
  await render();
  expect(order()).toEqual(['Play word first', 'Play word later']);
  expect(mockPlaybackArgs).toHaveBeenLastCalledWith('token', 'user', 'pub-release-a');
  expect(mockAudio.preload.mock.calls.at(-1)![0].flat().map((step: any) => step.occurrenceId)).toEqual(['first', 'later']);
  const visibleTranslation = () => renderer.root.findAll(node => node.props.children === 'կատու');
  expect(visibleTranslation()).toHaveLength(0);
  await act(async () => button('Reveal Armenian translation for first').props.onPress());
  expect(button('Hide Armenian translation for first')).toBeDefined();
  expect(visibleTranslation().length).toBeGreaterThan(0);
  await act(async () => button('Hide Armenian translation for first').props.onPress());
  expect(visibleTranslation()).toHaveLength(0);
  await act(async () => button('Reveal Armenian translation for first').props.onPress());
  await act(async () => button('Shuffle words').props.onPress());
  expect(order()).toEqual(['Play word later', 'Play word first']);
  expect(button('Reveal Armenian translation for first')).toBeDefined();
  expect(visibleTranslation()).toHaveLength(0);
  await act(async () => button('Restore text order').props.onPress());
  expect(order()).toEqual(['Play word first', 'Play word later']);
});

it('restarts the same word while it is playing and after it ends', async () => {
  await render();
  await act(async () => button('Play word first').props.onPress());
  mockAudio.playing = true; await refresh();
  await act(async () => button('Replay word first').props.onPress());
  expect(mockAudio.play).toHaveBeenCalledTimes(2);
  mockAudio.playing = false; await refresh();
  await act(async () => button('Play word first').props.onPress());
  expect(mockAudio.play).toHaveBeenCalledTimes(3);
});

it('lets a second tap retry the same word while its audio is loading', async () => {
  await render();
  await act(async () => button('Play word first').props.onPress());
  mockAudio.loading = true; await refresh();
  await act(async () => button('Loading word first').props.onPress());
  expect(mockAudio.play).toHaveBeenCalledTimes(2);
  expect(mockAudio.play.mock.calls[1]).toEqual(mockAudio.play.mock.calls[0]);
});

it('cancels preloading and resets order when switching texts', async () => {
  await render();
  await act(async () => button('Shuffle words').props.onPress());
  mockParams = { textReleaseId: 'release-b' }; await refresh();
  expect(mockCancel).toHaveBeenCalled();
  expect(mockPlaybackArgs).toHaveBeenLastCalledWith('token', 'user', 'pub-release-b');
  expect(order()).toEqual(['Play word another']);
  expect(button('Shuffle words').props.disabled).toBe(true);
  expect(button('Restore text order')).toBeUndefined();
});

it('keeps manual context available with both automatic sentence switches off', async () => {
  mockResource.settings = { libraryPlaySentenceAfterMiss: false, libraryPlaySentenceOnLongPress: false };
  await render();
  expect(button('Review settings')).toBeUndefined();
  await act(async () => button('Play word first').props.onLongPress());
  expect(mockAudio.play).not.toHaveBeenCalled();
  await act(async () => button('Play sentence').props.onPress());
  expect(mockAudio.play).toHaveBeenCalledTimes(1);
  await act(async () => button('Close').props.onPress());
  await act(async () => button("I don't remember first").props.onPress());
  expect(mockAudio.play).toHaveBeenLastCalledWith([expect.objectContaining({asset:fixture.occurrences[1].learning!.clip})],0,'pub-release-a');
});

it('uses the global reveal delay and fade duration', async () => {
  jest.useFakeTimers();
  mockResource.settings = { libraryRevealDelayMs: 1200, libraryFadeDurationMs: 0 };
  await render();
  await act(async () => button('I remember first').props.onPress());
  await act(async () => { jest.advanceTimersByTime(1199); });
  expect(button('Sure? first')).toBeUndefined();
  await act(async () => { jest.advanceTimersByTime(1); });
  await act(async () => { jest.advanceTimersByTime(50); });
  expect(button('Sure? first')).toBeDefined();
});

it.each([[true, false], [false, true]])(
  'applies sentence playback independently for misses (%s) and long presses (%s)',
  async (afterMiss, onHold) => {
    jest.useFakeTimers();
    mockResource.settings = { libraryPlaySentenceAfterMiss: afterMiss, libraryPlaySentenceOnLongPress: onHold };
    await render();
    await act(async () => button('Play word first').props.onLongPress());
    expect(mockAudio.play).toHaveBeenCalledTimes(onHold ? 1 : 0);
    await act(async () => button('Close').props.onPress());
    await act(async () => button("I don't remember first").props.onPress());
    await act(async () => { jest.advanceTimersByTime(180); });
    expect(mockAudio.play.mock.calls.slice(onHold ? 1 : 0).flatMap(([steps]) => steps.map(step => step.asset))).toEqual([
      fixture.occurrences[1].learning!.clip, ...(afterMiss ? [fixture.narration] : []),
    ]);
  },
);

it('starts a miss immediately during a stalled sentence lookup and cancels the follow-up on another tap', async () => {
  jest.useFakeTimers();
  jest.mocked(apiClient.getPublication).mockReturnValueOnce(new Promise(() => {}));
  await render();
  await act(async () => button("I don't remember first").props.onPress());
  expect(mockAudio.play).toHaveBeenCalledWith([expect.objectContaining({occurrenceId: 'first'})], 0, 'pub-release-a');
  await act(async () => button('Play word later').props.onPress());
  await act(async () => { jest.advanceTimersByTime(950); });
  expect(mockAudio.play).toHaveBeenCalledTimes(2);
  expect(mockAudio.play).toHaveBeenLastCalledWith([expect.objectContaining({occurrenceId: 'later'})], 0, 'pub-release-a');
  expect(button('I remember later').props.disabled).toBe(false);
});

it('retries a failed pronunciation without exposing technical errors or changing review answers', async () => {
  await render();
  await act(async () => button('Play word first').props.onPress());
  const message = 'Audio took too long to load. Tap the word to retry.';
  Object.assign(mockAudio, { error: message });
  await refresh();
  expect(renderer.root.findAll(node => node.props.children === message)).toHaveLength(0);
  await act(async () => button('Retry audio').props.onPress());
  expect(mockAudio.play).toHaveBeenCalledTimes(2);
  expect(mockAudio.play).toHaveBeenLastCalledWith([expect.objectContaining({occurrenceId: 'first'})], 0, 'pub-release-a');
  expect(saveReaderChanges).not.toHaveBeenCalled();
});

it('keeps the next clips ready across three pages, even after an unavailable word', async () => {
  jest.useFakeTimers();
  mockResource.settings = {libraryPlaySentenceAfterMiss:false};
  mockResource.words = Array.from({length:30}, (_,i) => {
    const word = makeWord('item'+i, 1);
    word.occurrence.charStart = i * 10;
    if (i === 14) word.occurrence.learning = null;
    return word;
  });
  await render();
  for (let i = 0; i < 30; i++) {
    const warm = mockAudio.warm.mock.calls.at(-1)![0] as PlaybackStep[][];
    expect(warm.flat().map(step => step.occurrenceId)).toEqual(
      mockResource.words.slice(i, i+3).filter(word => word.occurrence.learning).map(word => word.occurrence.id));
    await act(async () => button("I don't remember item"+i).props.onPress());
    if (i === 14) expect(renderer.root.findAll(node => node.props.children === 'Word audio unavailable.').length).toBeGreaterThan(0);
    else expect(mockAudio.play).toHaveBeenLastCalledWith([expect.objectContaining({occurrenceId: 'item'+i})], 0, 'pub-release-a');
    await act(async () => { jest.advanceTimersByTime(950); });
  }
  expect(mockAudio.play).toHaveBeenCalledTimes(29);
  expect(saveReaderChanges).toHaveBeenCalledTimes(30);
});

it('does not start a queued sentence when the app is in the background', async () => {
  jest.useFakeTimers();
  await render();
  await act(async () => button("I don't remember first").props.onPress());
  AppState.currentState = 'background';
  await act(async () => { jest.advanceTimersByTime(200); });
  expect(mockAudio.play).toHaveBeenCalledTimes(1);
});

it('does not start a sentence if the app backgrounds while fetching its recording', async () => {
  jest.useFakeTimers();
  const publication = await apiClient.getPublication('token', 'pub-release-a');
  let resolve!: (result: typeof publication) => void;
  jest.mocked(apiClient.getPublication).mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await render();
  await act(async () => button("I don't remember first").props.onPress());
  await act(async () => { jest.advanceTimersByTime(200); });
  AppState.currentState = 'background';
  await act(async () => resolve(publication));
  expect(mockAudio.play).toHaveBeenCalledTimes(1);
});
