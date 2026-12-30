import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { createAudioPlayer } from 'expo-audio';
import { useResource } from '../use-resource';
import { usePlayback } from '../use-playback';
import { prepareAudio, type PreparedAudio } from '../prepared-audio';
import { readingTapSteps, type PlaybackStep } from '../model';
import { sentenceFixture } from '../testing/fixture';

jest.mock('expo-router', () => ({
  useFocusEffect: (effect: React.EffectCallback) => jest.requireActual('react').useEffect(effect, [effect]),
}));
jest.mock('@/src/shared/auth/session-context', () => ({ useSession: () => mockSession }));
jest.mock('../prepared-audio', () => ({ prepareAudio: jest.fn() }));
jest.mock('expo-audio', () => ({
  setAudioModeAsync: async () => {},
  createAudioPlayer: jest.fn(() => ({
    currentTime: 0, isLoaded: true, play: jest.fn(), pause: jest.fn(), remove: jest.fn(),
    addListener: () => ({ remove: jest.fn() }),
  })),
}));

const mockSession = { token: 'old', user: { id: 'reader' } };
const load = jest.fn(async (token: string) => token);
let screen: ReactTestRenderer;
let audio: ReturnType<typeof usePlayback>;
let resource: ReturnType<typeof useResource<string>>;

function Player() {
  audio = usePlayback(mockSession.token, mockSession.user.id, 'publication');
  return null;
}

function Screen() {
  resource = useResource(load);
  return resource.value && !resource.loading ? <Player /> : null;
}

function prepared([step]: PlaybackStep[]): PreparedAudio {
  return { uri: step.asset.id, sampleRate: 100, frameCount: 400, dispose: jest.fn(),
    spans: [{ start: 0, end: 400, sourceStart: step.startSample, sourceEnd: step.endSample, step }] };
}
const tap = (index: number) => audio.play(readingTapSteps(sentenceFixture, sentenceFixture.occurrences[index]));
const update = async (token: string, id = 'reader') => {
  mockSession.token = token; mockSession.user = { id };
  await act(async () => screen.update(<Screen />));
};

beforeEach(async () => {
  jest.useFakeTimers(); jest.clearAllMocks();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockSession.token = 'old'; mockSession.user = { id: 'reader' };
  jest.mocked(prepareAudio).mockImplementation(async steps => prepared(steps));
  await act(async () => { screen = create(<Screen />); });
});
afterEach(async () => {
  await act(async () => screen.unmount());
  jest.useRealTimers();
});

it('keeps an in-flight tap through token rotation and uses the fresh token on the next tap and retry', async () => {
  let release!: () => void;
  jest.mocked(prepareAudio).mockImplementationOnce(steps => new Promise(resolve => {
    release = () => resolve(prepared(steps));
  }));
  await act(async () => { void tap(0); });
  expect(audio.loading).toBe(true);
  await update('new');
  expect(load).toHaveBeenCalledTimes(1);
  await act(async () => release());
  expect(audio.playing).toBe(true);
  await act(async () => tap(2));
  expect(jest.mocked(prepareAudio).mock.calls.map(call => call[2])).toEqual(['old', 'new']);
  await act(async () => resource.retry());
  expect(load).toHaveBeenLastCalledWith('new');
});

it('stops playback on an account switch or logout and hides the previous resource', async () => {
  await act(async () => tap(0));
  const first = jest.mocked(createAudioPlayer).mock.results[0].value;
  await update('second', 'different');
  expect(first.remove).toHaveBeenCalledTimes(1);
  expect(resource.value).toBe('second');
  await act(async () => tap(0));
  const second = jest.mocked(createAudioPlayer).mock.results[1].value;
  await update('', '');
  expect(second.remove).toHaveBeenCalledTimes(1);
  expect(resource.value).toBeNull();
});
