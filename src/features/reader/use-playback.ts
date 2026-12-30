import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { PlaybackStep } from './model';
import { initialPlaybackState, SentencePlayback } from './sentence-playback';

export function usePlayback(token: string, userId: string, publicationId: string) {
  const [state, setState] = useState(initialPlaybackState);
  const engine = useRef<SentencePlayback | null>(null);
  const credential = useRef(token);
  const account = token ? userId : '';
  useLayoutEffect(() => { credential.current = token; }, [token]);
  useEffect(() => {
    setState(initialPlaybackState);
    if (!account) return;
    const current = new SentencePlayback(credential.current, account, setState);
    engine.current = current;
    return () => { engine.current = null; current.dispose(); };
  }, [account, publicationId]);
  // Rotating the same account's credential must not cancel the tap that
  // triggered the refresh or discard already prepared audio.
  useEffect(() => { engine.current?.updateToken(token); }, [token]);
  const pause = useCallback(() => engine.current?.pause(), []);
  const stop = useCallback(() => engine.current?.stop(), []);
  const play = useCallback((steps: PlaybackStep[], pauseMs = 0, activePublication = publicationId, sample?: number) =>
    engine.current?.play(steps, pauseMs, activePublication, sample) ?? Promise.resolve(), [publicationId]);
  const warm = useCallback((plans: PlaybackStep[][], pauseMs = 0, sample = 0) =>
    // Warm again when a different account gets its own player.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    engine.current?.warm(plans, pauseMs, publicationId, sample), [publicationId, account]);
  const preload = useCallback((plans: PlaybackStep[][], pauseMs = 0) =>
    // Likewise for background downloads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    engine.current?.preload(plans, pauseMs, publicationId), [publicationId, account]);
  const resume = useCallback(() => engine.current?.resume() ?? Promise.resolve(), []);
  const setSample = useCallback((sample: number) => setState(previous => ({ ...previous, sample })), []);
  useFocusEffect(useCallback(() => () => stop(), [stop]));
  useEffect(() => {
    const listener = AppState.addEventListener('change', next => { if (next !== 'active') pause(); });
    return () => listener.remove();
  }, [pause]);
  return { ...state, play, warm, preload, pause, stop, resume, setSample };
}
