import { Platform } from 'react-native';
import { File } from 'expo-file-system';
import * as FileSystem from 'expo-file-system/legacy';
import { retainReaderAudio } from './asset-cache';
import type { PlaybackStep } from './model';
import { createPlaybackTrack, decodeReaderWav, type PlaybackTrack } from './playback-track';

export type PreparedAudio = Omit<PlaybackTrack, 'parts'> & { uri: string; dispose: () => void };

export async function prepareAudio(steps: PlaybackStep[], pauseMs: number, token: string, userId: string,
  publicationId: string, signal: AbortSignal, padEnd = false, trimStart = false): Promise<PreparedAudio> {
  const check = () => { if (signal.aborted) throw new Error('Playback cancelled'); };
  check();
  const assets = [...new Map(steps.map(step => [step.asset.id, step.asset])).values()];
  const decoded = new Map<string, ReturnType<typeof decodeReaderWav>>();
  const single = steps.length === 1 ? steps[0] : undefined;
  const direct = single && !padEnd && !trimStart && single.startSample === 0 &&
    single.endSample === single.asset.frameCount;
  // Sequential reads bound peak allocation and give cancellation a chance
  // between assets. Keep the source file while a prepared player can use it.
  for (const asset of assets) {
    const { uri, release } = await retainReaderAudio(token, userId, publicationId, asset);
    let useSource = false;
    try {
      check();
      const bytes = Platform.OS === 'web' ? new Uint8Array(await (await fetch(uri, { signal })).arrayBuffer()) : await new File(uri).bytes();
      check();
      const audio = decodeReaderWav(bytes);
      decoded.set(asset.id, audio);
      if (direct) {
        const { frameCount, sampleRate, spans } = createPlaybackTrack(steps, decoded, pauseMs);
        useSource = true;
        return { uri, dispose: release, frameCount, sampleRate, spans };
      }
    } finally {
      if (!useSource) release();
    }
  }
  const { parts, ...track } = createPlaybackTrack(steps, decoded, pauseMs, padEnd, trimStart);
  check();
  if (Platform.OS === 'web') {
    const uri = URL.createObjectURL(new Blob(parts as BlobPart[], { type: 'audio/wav' }));
    return { ...track, uri, dispose: () => URL.revokeObjectURL(uri) };
  }
  if (!FileSystem.cacheDirectory) throw new Error('Audio storage is unavailable on this device');
  // Keep temporary tracks inside the private cache cleared on logout, including
  // files left by an OS termination before normal playback cleanup could run.
  const root = `${FileSystem.cacheDirectory}reader-v2/`;
  await FileSystem.makeDirectoryAsync(root, { intermediates: true });
  check();
  const file = new File(`${root}track-${Date.now()}-${Math.random().toString(36).slice(2)}.wav`);
  file.create();
  const handle = file.open();
  try {
    let writes = 0;
    for (const part of parts) for (let offset = 0; offset < part.length; offset += 256 * 1024) {
      check();
      handle.writeBytes(part.subarray(offset, offset + 256 * 1024));
      if (++writes % 8 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    handle.close();
    check();
    if (file.size !== 44 + track.frameCount * 2) throw new Error('Prepared audio is incomplete');
    return { ...track, uri: file.uri, dispose: () => { if (file.exists) file.delete(); } };
  } catch (error) {
    try { handle.close(); } catch { /* Already closed. */ }
    if (file.exists) file.delete();
    throw error;
  }
}
