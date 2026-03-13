import { useEffect, useMemo, useState } from "react";
import { useParams } from "react-router-dom";
import GoogleMapPanel from "@/components/wandersafe/GoogleMapPanel";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";
import type { GeoPoint } from "@/lib/geo";

type SharedTripSnapshot = Database["public"]["Functions"]["get_shared_trip_status"]["Returns"][number];

const SharedTrip = () => {
  const { shareToken } = useParams<{ shareToken: string }>();
  const [snapshot, setSnapshot] = useState<SharedTripSnapshot | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    if (!shareToken) {
      setIsLoading(false);
      return;
    }

    let active = true;

    const loadSharedTrip = async () => {
      const { data, error } = await supabase.rpc("get_shared_trip_status", { _token: shareToken });
      if (!active) return;

      if (error) {
        setSnapshot(null);
      } else {
        setSnapshot(data?.[0] ?? null);
      }

      setIsLoading(false);
    };

    void loadSharedTrip();
    const interval = window.setInterval(() => void loadSharedTrip(), 12000);

    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [shareToken]);

  const position = useMemo<GeoPoint | null>(() => {
    if (!snapshot?.latitude || !snapshot?.longitude) return null;

    return {
      lat: snapshot.latitude,
      lng: snapshot.longitude,
    };
  }, [snapshot]);

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4 py-10">
        <p className="text-muted-foreground">Loading shared trip...</p>
      </main>
    );
  }

  if (!snapshot) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4 py-10">
        <Card className="w-full max-w-lg rounded-2xl border-border/80 bg-card/95 shadow-card">
          <CardHeader>
            <CardTitle>Trip link unavailable</CardTitle>
            <CardDescription>This link may be revoked or invalid.</CardDescription>
          </CardHeader>
        </Card>
      </main>
    );
  }

  return (
    <main className="min-h-screen px-4 py-8 md:px-8 md:py-10">
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <header className="rounded-2xl border border-border/80 bg-surface-gradient p-5 shadow-card md:p-6">
          <Badge variant="secondary" className="mb-3 uppercase tracking-[0.2em]">
            Shared trip
          </Badge>
          <h1 className="font-display text-3xl font-bold">{snapshot.title}</h1>
          <p className="mt-2 text-muted-foreground">Live status shared by {snapshot.owner_name}.</p>
        </header>

        <GoogleMapPanel currentPosition={position} title="Shared trip live map" className="h-full" />

        <Card className="rounded-2xl border-border/80 bg-card/95 shadow-card">
          <CardContent className="flex flex-wrap items-center justify-between gap-3 p-6">
            <p className="text-sm text-muted-foreground">Status</p>
            <Badge>{snapshot.status}</Badge>
            <p className="text-sm text-muted-foreground">
              Last update: {snapshot.recorded_at ? new Date(snapshot.recorded_at).toLocaleString() : "No GPS update yet"}
            </p>
          </CardContent>
        </Card>
      </div>
    </main>
  );
};

export default SharedTrip;
