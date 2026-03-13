import { cn } from "@/lib/utils";
import type { GeoPoint } from "@/lib/geo";

interface GoogleMapPanelProps {
  className?: string;
  currentPosition: GeoPoint | null;
  fallbackCenter?: GeoPoint | null;
  title?: string;
}

const GoogleMapPanel = ({ className, currentPosition, fallbackCenter, title = "Live GPS tracking" }: GoogleMapPanelProps) => {
  const mapPoint = currentPosition ?? fallbackCenter;

  if (!mapPoint) {
    return (
      <div className={cn("flex h-[20rem] items-center justify-center rounded-2xl border border-border/80 bg-card/90 p-6 text-center shadow-card", className)}>
        <p className="text-muted-foreground">Start a trip to begin live bus tracking on Google Maps.</p>
      </div>
    );
  }

  const mapSrc = `https://maps.google.com/maps?q=${mapPoint.lat},${mapPoint.lng}&z=15&output=embed`;

  return (
    <section className={cn("overflow-hidden rounded-2xl border border-border/80 bg-card/90 shadow-card", className)} aria-label={title}>
      <iframe
        key={mapSrc}
        src={mapSrc}
        title={title}
        loading="lazy"
        referrerPolicy="no-referrer-when-downgrade"
        className="h-[22rem] w-full"
      />
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 px-4 py-3 text-sm text-muted-foreground">
        <p>
          Lat: {mapPoint.lat.toFixed(5)} • Lng: {mapPoint.lng.toFixed(5)}
        </p>
        <p>Google Maps live embed</p>
      </div>
    </section>
  );
};

export default GoogleMapPanel;
