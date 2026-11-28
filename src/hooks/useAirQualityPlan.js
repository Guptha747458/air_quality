import { useState, useCallback, useRef } from 'react';

async function postJson(path, payload) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Request failed');
  return data;
}

export function useAirQualityPlan(profile, setField) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState('');
  const [qaLoading, setQaLoading] = useState(false);

  const requestSequence = useRef(0);
  const profileRef = useRef(profile);
  profileRef.current = profile;

  const fetchPlan = useCallback(async (locationOverride) => {
    const current = profileRef.current;
    const targetLocation = (locationOverride ?? current.location).trim();
    if (!targetLocation) return;

    const requestId = ++requestSequence.current;
    setLoading(true);
    setError('');
    setAnswer('');
    try {
      const result = await postJson('/api/plan', {
        location: targetLocation,
        household: { ...current, location: targetLocation },
      });
      if (requestId === requestSequence.current) setData(result);
    } catch (cause) {
      if (requestId === requestSequence.current) setError(cause.message);
    } finally {
      if (requestId === requestSequence.current) setLoading(false);
    }
  }, []);

  const generate = useCallback(() => fetchPlan(), [fetchPlan]);

  const ask = useCallback(async (queryText) => {
    const query = (queryText || '').trim();
    if (!query || qaLoading) return;
    setQaLoading(true);
    setAnswer('');
    try {
      const result = await postJson('/api/qa', {
        location: profileRef.current.location,
        household: profileRef.current,
        question: query,
      });
      setAnswer(result.answer);
    } catch (cause) {
      setAnswer(cause.message);
    } finally {
      setQaLoading(false);
    }
  }, [qaLoading]);

  const handleGeoLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setError('Geolocation is not supported by your browser.');
      return;
    }
    setLoading(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const locStr = `${pos.coords.latitude.toFixed(4)}, ${pos.coords.longitude.toFixed(4)}`;
        setField('location', locStr);
        fetchPlan(locStr);
      },
      () => {
        setLoading(false);
        setError('Location access was denied. Please select or type your city.');
      },
      { timeout: 8000 }
    );
  }, [fetchPlan, setField]);

  return { data, loading, error, answer, qaLoading, generate, ask, handleGeoLocation };
}
