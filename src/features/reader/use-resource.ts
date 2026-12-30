import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { useSession } from '@/src/shared/auth/session-context';

export function useResource<T>(load: (token: string) => Promise<T>) {
  const { token, user } = useSession();
  const userId = token ? user?.id : undefined;
  // A successful token refresh can occur inside an audio request. Keep the
  // focused screen mounted and use the fresh credential on retry or refocus.
  const credential = useRef(token);
  useLayoutEffect(() => { credential.current = token; }, [token]);
  const [owner, setOwner] = useState<string>();
  const [value, setValue] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  useFocusEffect(useCallback(() => {
    // A manual retry intentionally invalidates this focused request.
    void attempt;
    const currentToken = credential.current;
    if (!currentToken || !userId) {
      setOwner(undefined); setValue(null);
      return;
    }
    let active = true;
    setOwner(userId); setValue(null); setLoading(true); setError(null);
    load(currentToken).then(result => { if (active) setValue(result); })
      .catch(failure => { if (active) setError(failure instanceof Error ? failure.message : 'Unable to load content'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [attempt, load, userId]));
  const current = !!userId && owner === userId;
  return { value: current ? value : null, setValue, loading: !current || loading,
    error: current ? error : null, retry: () => setAttempt(n => n + 1) };
}
