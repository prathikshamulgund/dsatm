export type GeoPoint = {
  lat: number;
  lng: number;
  accuracy?: number | null;
  speed?: number | null;
  heading?: number | null;
};

export const fromGeolocationPosition = (position: GeolocationPosition): GeoPoint => ({
  lat: position.coords.latitude,
  lng: position.coords.longitude,
  accuracy: position.coords.accuracy,
  speed: position.coords.speed,
  heading: position.coords.heading,
});

export const getCurrentLocation = (options?: PositionOptions): Promise<GeoPoint> => {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) {
      reject(new Error("Geolocation is not supported in this browser."));
      return;
    }

    navigator.geolocation.getCurrentPosition(
      (position) => resolve(fromGeolocationPosition(position)),
      (error) => reject(error),
      {
        enableHighAccuracy: true,
        maximumAge: 3000,
        timeout: 10000,
        ...options,
      },
    );
  });
};

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

export const distanceKm = (a: GeoPoint, b: GeoPoint): number => {
  const earthRadiusKm = 6371;
  const dLat = toRadians(b.lat - a.lat);
  const dLng = toRadians(b.lng - a.lng);

  const lat1 = toRadians(a.lat);
  const lat2 = toRadians(b.lat);

  const haversine =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLng / 2) ** 2;

  return 2 * earthRadiusKm * Math.asin(Math.sqrt(haversine));
};
