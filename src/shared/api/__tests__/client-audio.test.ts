import { fetch as expoFetch } from 'expo/fetch';
import { API_REQUEST_TIMEOUT_MS, apiClient, setApiAuthRefreshHandler } from '../client';

jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));

const originalFetch = global.fetch;
const webFetch = jest.fn();
const nativeFetch = expoFetch as jest.Mock;

beforeEach(() => {
  jest.useFakeTimers();
  global.fetch = webFetch;
});

afterEach(() => {
  global.fetch = originalFetch;
  setApiAuthRefreshHandler(null);
  webFetch.mockReset();
  nativeFetch.mockReset();
  jest.useRealTimers();
});

it.each([
  { method: 'blob', fetcher: webFetch, request: apiClient.getReaderAudio },
  { method: 'bytes', fetcher: nativeFetch, request: apiClient.getReaderAudioBytes },
])('times out a stalled audio $method transfer after receiving headers', async ({ method, fetcher, request }) => {
  const body = jest.fn(() => new Promise(() => {}));
  fetcher.mockResolvedValueOnce({ ok: true, [method]: body });
  const pending = request('token', 'publication', 'clip');
  await jest.advanceTimersByTimeAsync(0);
  expect(body).toHaveBeenCalledTimes(1);
  jest.advanceTimersByTime(API_REQUEST_TIMEOUT_MS);
  expect(fetcher.mock.calls[0][1].signal.aborted).toBe(true);
  await expect(pending).rejects.toMatchObject({ status: 0, code: 'TIMEOUT' });
});

it('cancels an unfinished native audio body and clears its deadline', async () => {
  const controller = new AbortController();
  const body = jest.fn(() => new Promise(() => {}));
  nativeFetch.mockResolvedValueOnce({ ok: true, bytes: body });
  const pending = apiClient.getReaderAudioBytes('token', 'publication', 'clip', controller.signal);
  await jest.advanceTimersByTimeAsync(0);
  expect(body).toHaveBeenCalledTimes(1);
  controller.abort();
  expect(nativeFetch.mock.calls[0][1].signal.aborted).toBe(true);
  await expect(pending).rejects.toMatchObject({ status: 0, code: 'ABORTED' });
  expect(jest.getTimerCount()).toBe(0);
});

it('retries a 401 with fresh credentials and a separate audio deadline', async () => {
  const bytes = new Uint8Array([1, 2]);
  const refresh = jest.fn(async () => {
    expect(jest.getTimerCount()).toBe(0);
    return 'new';
  });
  setApiAuthRefreshHandler(refresh);
  nativeFetch.mockResolvedValueOnce({ ok: false, status: 401, text: async () => '{}' })
    .mockResolvedValueOnce({ ok: true, bytes: async () => bytes });
  await expect(apiClient.getReaderAudioBytes('old', 'publication', 'clip')).resolves.toBe(bytes);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(nativeFetch.mock.calls[1][1].headers.get('Authorization')).toBe('Bearer new');
  expect(jest.getTimerCount()).toBe(0);
});
