import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { ReaderScreen } from '../reader-screen';
import { DEFAULT_MODES, type PlaybackStep } from '../model';
import { sentenceFixture } from '../testing/fixture';

// Exercise the screen, playback hook and session together, starting from idle.
// Only the file preparation and the platform player are simulated.
jest.mock('expo-router', () => ({ useRouter: () => ({}), useFocusEffect: jest.fn() }));
jest.mock('react-native-safe-area-context', () => ({ SafeAreaView: jest.requireActual('react-native').View }));
jest.mock('@/src/shared/auth/session-context', () => ({ useSession: () => mockSession }));
jest.mock('../use-resource', () => ({ useResource: () => ({ value: mockResource }) }));
jest.mock('../sync-notice', () => ({ SyncNotice: () => null }));
jest.mock('../state-store', () => ({ pendingReaderChanges: async () => [] }));
jest.mock('../prepared-audio', () => ({
  prepareAudio: async ([step]: PlaybackStep[]) => ({
    uri: step.asset.id, sampleRate: 100, frameCount: 400, dispose: jest.fn(),
    spans: [{ start: 0, end: 400, sourceStart: step.startSample, sourceEnd: step.endSample, step }],
  }),
}));
jest.mock('expo-audio', () => ({
  setAudioModeAsync: async () => {},
  createAudioPlayer: ({ uri }: { uri: string }) => {
    const player = {
      currentTime: 0, isLoaded: true, play: jest.fn(), pause: jest.fn(), seekTo: jest.fn(async () => {}),
      remove: jest.fn(), addListener: () => ({ remove: jest.fn() }),
    };
    mockPlayers.set(uri, player);
    return player;
  },
}));

const mockPlayers = new Map<string, { currentTime: number; play: jest.Mock; pause: jest.Mock; seekTo: jest.Mock }>();
const mockSession = { token: 'token', user: { id: 'reader' } };
const text = {
  ...sentenceFixture, narrationSource: 'SENTENCES',
  narration: { kind: 'sentences', sampleRate: 100, frameCount: 900 },
  sentences: sentenceFixture.sentences.map(sentence => ({ ...sentence, asset: {
    id: sentence.id, sha256: 'hash', mimeType: 'audio/wav', byteLength: 844, frameCount: 400, sampleRate: 100,
  } })),
};
const mockResource = {
  response: { publicationId: 'pub', manifest: { title: 'Test', texts: [text] }, words: [], progress: [] },
  settings: { readingModes: [DEFAULT_MODES[2]], mainTextFontSize: 18, translationFontSize: 12 },
};

it('enables Pause for a tapped unit, resumes the same player midway, and returns to idle on completion', async () => {
  jest.useFakeTimers();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  let screen!: ReactTestRenderer;
  await act(async () => { screen = create(<ReaderScreen lessonId="lesson" />); });
  try {
    const word = (id: string) => screen.root.findByProps({ testID: 'reader-word-' + id }).props;
    const control = (title: string) => screen.root.findAll(node => node.props.title === title && node.props.onPress)[0].props;
    const untouched = word('a1').onPress;
    expect(control('Play').disabled).toBe(true);
    await act(async () => word('a2').onPress());
    const player = mockPlayers.get('s2')!;
    expect(player.play).toHaveBeenCalledTimes(1);
    expect(control('Pause').disabled).toBe(false);
    // A change to the dock must not force every word in a long passage to redraw.
    expect(word('a1').onPress).toBe(untouched);
    player.currentTime = 2;
    await act(async () => control('Pause').onPress());
    expect(player.pause).toHaveBeenCalledTimes(1);
    expect(control('Resume').disabled).toBe(false);
    await act(async () => control('Resume').onPress());
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(player.seekTo).not.toHaveBeenCalled();
    expect(control('Pause').disabled).toBe(false);
    player.currentTime = 4;
    await act(async () => { jest.advanceTimersByTime(50); });
    expect(control('Play').disabled).toBe(true);
  } finally {
    await act(async () => screen.unmount());
    jest.useRealTimers();
  }
});
