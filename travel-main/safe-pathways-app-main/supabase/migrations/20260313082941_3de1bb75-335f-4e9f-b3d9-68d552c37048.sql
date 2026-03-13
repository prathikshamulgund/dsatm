-- Public share function for trusted contacts (read-only, token-based)
CREATE OR REPLACE FUNCTION public.get_shared_trip_status(_token TEXT)
RETURNS TABLE (
  trip_id UUID,
  title TEXT,
  status TEXT,
  latitude DOUBLE PRECISION,
  longitude DOUBLE PRECISION,
  recorded_at TIMESTAMPTZ,
  owner_name TEXT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT
    t.id AS trip_id,
    t.title,
    t.status,
    lu.latitude,
    lu.longitude,
    lu.recorded_at,
    COALESCE(p.full_name, 'WanderSafe User') AS owner_name
  FROM public.trip_shares ts
  JOIN public.trips t ON t.id = ts.trip_id
  LEFT JOIN public.profiles p ON p.id = t.user_id
  LEFT JOIN LATERAL (
    SELECT latitude, longitude, recorded_at
    FROM public.location_updates lu2
    WHERE lu2.trip_id = t.id
    ORDER BY lu2.recorded_at DESC
    LIMIT 1
  ) lu ON TRUE
  WHERE ts.share_token = _token
    AND ts.status = 'active'
  ORDER BY ts.created_at DESC
  LIMIT 1
$$;

GRANT EXECUTE ON FUNCTION public.get_shared_trip_status(TEXT) TO anon, authenticated;