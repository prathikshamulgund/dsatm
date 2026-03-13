import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { distanceKm, fromGeolocationPosition, getCurrentLocation, type GeoPoint } from "@/lib/geo";
import { AlertTriangle, Copy, LogOut, MapPinned, Share2, ShieldAlert, UserRound } from "lucide-react";
import { toast } from "sonner";
import GoogleMapPanel from "./GoogleMapPanel";
import emailjs from "@emailjs/browser";

type Contact = Tables<"trusted_contacts">;
type Trip = Tables<"trips">;
type Alert = Tables<"sos_alerts">;
type Profile = Tables<"profiles">;

interface WanderSafeDashboardProps {
  session: Session;
}

const EMAILJS_SERVICE_ID = "service_eusauy9";
const EMAILJS_TEMPLATE_ID = "template_ka6g0uq";
const EMAILJS_PUBLIC_KEY = "XNbHd2wPNZJlUa7Cb";

const SPEED_LIMIT_KMH = 80;
const STOP_ALERT_MS = 2 * 60 * 1000;
const NO_MOVE_ALERT_MS = 10 * 60 * 1000;
const GPS_LOST_ALERT_MS = 5 * 60 * 1000;
const NIGHT_START = 22;
const NIGHT_END = 5;

const WanderSafeDashboard = ({ session }: WanderSafeDashboardProps) => {
  const userId = session.user.id;

  const [profile, setProfile] = useState<Profile | null>(null);
  const [activeTrip, setActiveTrip] = useState<Trip | null>(null);
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [adminAlerts, setAdminAlerts] = useState<Alert[]>([]);
  const [tripTitle, setTripTitle] = useState("Bus commute");
  const [currentPosition, setCurrentPosition] = useState<GeoPoint | null>(null);
  const [geofenceRadiusKm, setGeofenceRadiusKm] = useState(5);
  const [lastSharedLink, setLastSharedLink] = useState<string | null>(null);
  const [contactName, setContactName] = useState("");
  const [contactEmail, setContactEmail] = useState("");
  const [contactPhone, setContactPhone] = useState("");
  const [contactRelationship, setContactRelationship] = useState("");
  const [isAdmin, setIsAdmin] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [speedKmh, setSpeedKmh] = useState(0);
  const [suspiciousEvents, setSuspiciousEvents] = useState<string[]>([]);

  const watchIdRef = useRef<number | null>(null);
  const lastSyncRef = useRef(0);
  const geofenceTriggeredRef = useRef(false);
  const lastSpeedRef = useRef(0);
  const lastPositionRef = useRef<GeoPoint | null>(null);
  const stopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const noMoveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const gpsLostTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nightAlertedRef = useRef(false);
  const alertCooldownRef = useRef<Record<string, number>>({});
  const contactsRef = useRef<Contact[]>([]);
  const activeTripRef = useRef<Trip | null>(null);

  useEffect(() => { contactsRef.current = contacts; }, [contacts]);
  useEffect(() => { activeTripRef.current = activeTrip; }, [activeTrip]);

  const tripOrigin = useMemo<GeoPoint | null>(() => {
    if (!activeTrip || activeTrip.origin_lat === null || activeTrip.origin_lng === null) return null;
    return { lat: activeTrip.origin_lat, lng: activeTrip.origin_lng };
  }, [activeTrip]);

  const refreshAdminAlerts = useCallback(async () => {
    const { data, error } = await supabase.from("sos_alerts").select("*").order("created_at", { ascending: false }).limit(20);
    if (error) { toast.error("Could not load admin alerts."); return; }
    setAdminAlerts(data ?? []);
  }, []);

  const loadDashboard = useCallback(async () => {
    setIsLoading(true);
    const [profileRes, activeTripRes, contactsRes, rolesRes] = await Promise.all([
      supabase.from("profiles").select("*").eq("id", userId).maybeSingle(),
      supabase.from("trips").select("*").eq("user_id", userId).eq("status", "active").order("started_at", { ascending: false }).limit(1).maybeSingle(),
      supabase.from("trusted_contacts").select("*").eq("user_id", userId).order("created_at", { ascending: false }),
      supabase.from("user_roles").select("role").eq("user_id", userId),
    ]);
    if (profileRes.error) { toast.error("Unable to load profile."); } else { setProfile(profileRes.data ?? null); }
    if (contactsRes.error) { toast.error("Unable to load trusted contacts."); } else { setContacts(contactsRes.data ?? []); }
    if (activeTripRes.error) { toast.error("Unable to load active trip."); setActiveTrip(null); }
    else {
      setActiveTrip(activeTripRes.data ?? null);
      if (activeTripRes.data?.id) {
        const { data: latestLocation } = await supabase.from("location_updates").select("latitude, longitude, accuracy_m, speed_mps, heading_deg").eq("trip_id", activeTripRes.data.id).order("recorded_at", { ascending: false }).limit(1).maybeSingle();
        if (latestLocation) setCurrentPosition({ lat: latestLocation.latitude, lng: latestLocation.longitude, accuracy: latestLocation.accuracy_m, speed: latestLocation.speed_mps, heading: latestLocation.heading_deg });
      }
    }
    const roles = rolesRes.data ?? [];
    const admin = roles.some((row) => row.role === "admin");
    setIsAdmin(admin);
    if (admin) await refreshAdminAlerts();
    setIsLoading(false);
  }, [refreshAdminAlerts, userId]);

  useEffect(() => { void loadDashboard(); }, [loadDashboard]);

  const triggerSuspiciousAlert = useCallback(async (reason: string, lat: number, lng: number) => {
    const now = Date.now();
    const key = reason.split(":")[0];
    if (alertCooldownRef.current[key] && now - alertCooldownRef.current[key] < 5 * 60 * 1000) return;
    alertCooldownRef.current[key] = now;
    const time = new Date().toLocaleString();
    setSuspiciousEvents((prev) => [`${time}: ${reason}`, ...prev.slice(0, 9)]);
    toast.warning(`⚠️ ${reason}`);
    await supabase.from("sos_alerts").insert({ user_id: userId, trip_id: activeTripRef.current?.id ?? null, latitude: lat, longitude: lng, message: reason });
    const currentContacts = contactsRef.current.filter((c) => c.email);
    if (currentContacts.length > 0) {
      const mapsLink = `https://www.google.com/maps?q=${lat},${lng}`;
      await Promise.all(currentContacts.map((contact) =>
        emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, {
          name: contact.name, email: contact.email, time,
          message: `⚠️ SUSPICIOUS ACTIVITY\n\nReason: ${reason}\nTraveler: ${session.user.email}\n📍 Location: ${lat.toFixed(5)}, ${lng.toFixed(5)}\n🗺️ Maps: ${mapsLink}\n🕐 Time: ${time}\n\nPlease check on them immediately!`,
        }, EMAILJS_PUBLIC_KEY)
      ));
    }
  }, [userId, session.user.email]);

  useEffect(() => {
    if (!activeTrip) {
      if (watchIdRef.current !== null) navigator.geolocation.clearWatch(watchIdRef.current);
      watchIdRef.current = null;
      geofenceTriggeredRef.current = false;
      nightAlertedRef.current = false;
      if (stopTimerRef.current) { clearTimeout(stopTimerRef.current); stopTimerRef.current = null; }
      if (noMoveTimerRef.current) { clearTimeout(noMoveTimerRef.current); noMoveTimerRef.current = null; }
      if (gpsLostTimerRef.current) { clearTimeout(gpsLostTimerRef.current); gpsLostTimerRef.current = null; }
      return;
    }
    if (!navigator.geolocation) { toast.error("Geolocation is not supported by this browser."); return; }

    noMoveTimerRef.current = setTimeout(() => {
      const pos = lastPositionRef.current;
      if (pos) void triggerSuspiciousAlert("Trip started but no movement for 10 minutes", pos.lat, pos.lng);
    }, NO_MOVE_ALERT_MS);

    const resetGpsLostTimer = () => {
      if (gpsLostTimerRef.current) clearTimeout(gpsLostTimerRef.current);
      gpsLostTimerRef.current = setTimeout(() => {
        const pos = lastPositionRef.current;
        if (pos) void triggerSuspiciousAlert("GPS signal lost for 5+ minutes during active trip", pos.lat, pos.lng);
      }, GPS_LOST_ALERT_MS);
    };
    resetGpsLostTimer();

    watchIdRef.current = navigator.geolocation.watchPosition(
      (position) => {
        const point = fromGeolocationPosition(position);
        setCurrentPosition(point);
        resetGpsLostTimer();

        const speedMs = point.speed ?? 0;
        const currentSpeedKmh = Math.round(speedMs * 3.6);
        setSpeedKmh(currentSpeedKmh);

        if (currentSpeedKmh > SPEED_LIMIT_KMH) {
          void triggerSuspiciousAlert(`Overspeeding: ${currentSpeedKmh} km/h (limit ${SPEED_LIMIT_KMH} km/h)`, point.lat, point.lng);
        }

        const prevSpeed = lastSpeedRef.current;
        if (prevSpeed > 40 && currentSpeedKmh < prevSpeed - 30) {
          void triggerSuspiciousAlert(`Sudden sharp braking: ${prevSpeed} → ${currentSpeedKmh} km/h`, point.lat, point.lng);
        }
        lastSpeedRef.current = currentSpeedKmh;

        if (currentSpeedKmh >= 2) {
          if (noMoveTimerRef.current) { clearTimeout(noMoveTimerRef.current); noMoveTimerRef.current = null; }
          if (stopTimerRef.current) { clearTimeout(stopTimerRef.current); stopTimerRef.current = null; }
        } else {
          if (!stopTimerRef.current) {
            stopTimerRef.current = setTimeout(() => {
              void triggerSuspiciousAlert("Vehicle stopped for 2+ minutes during trip", point.lat, point.lng);
              stopTimerRef.current = null;
            }, STOP_ALERT_MS);
          }
        }

        const hour = new Date().getHours();
        const isNight = hour >= NIGHT_START || hour < NIGHT_END;
        if (isNight && currentSpeedKmh > 5 && !nightAlertedRef.current) {
          nightAlertedRef.current = true;
          void triggerSuspiciousAlert(`Night travel detected at ${new Date().toLocaleTimeString()}`, point.lat, point.lng);
        }
        if (!isNight) nightAlertedRef.current = false;

        lastPositionRef.current = point;

        const now = Date.now();
        if (now - lastSyncRef.current >= 10000) {
          lastSyncRef.current = now;
          void supabase.from("location_updates").insert({ trip_id: activeTrip.id, user_id: userId, latitude: point.lat, longitude: point.lng, accuracy_m: point.accuracy ?? null, speed_mps: point.speed ?? null, heading_deg: point.heading ?? null });
        }

        if (tripOrigin && !geofenceTriggeredRef.current) {
          const movedKm = distanceKm(tripOrigin, point);
          if (movedKm > geofenceRadiusKm) {
            geofenceTriggeredRef.current = true;
            void triggerSuspiciousAlert(`Route deviation: ${movedKm.toFixed(1)} km outside geofence (${geofenceRadiusKm} km)`, point.lat, point.lng);
          }
        }
      },
      () => { toast.error("Unable to access location updates."); },
      { enableHighAccuracy: true, maximumAge: 3000, timeout: 10000 },
    );

    return () => {
      if (watchIdRef.current !== null) { navigator.geolocation.clearWatch(watchIdRef.current); watchIdRef.current = null; }
      if (stopTimerRef.current) { clearTimeout(stopTimerRef.current); stopTimerRef.current = null; }
      if (noMoveTimerRef.current) { clearTimeout(noMoveTimerRef.current); noMoveTimerRef.current = null; }
      if (gpsLostTimerRef.current) { clearTimeout(gpsLostTimerRef.current); gpsLostTimerRef.current = null; }
    };
  }, [activeTrip, geofenceRadiusKm, tripOrigin, userId, triggerSuspiciousAlert]);

  useEffect(() => {
    const channelName = `wandersafe-notifications-${userId}`;
    let channel = supabase.channel(channelName)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "trip_shares", filter: `shared_by=eq.${userId}` }, () => { toast.success("Trip shared with trusted contact."); })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sos_alerts", filter: `user_id=eq.${userId}` }, (payload) => { const next = payload.new as Alert; toast.info(`SOS alert updated: ${next.status}`); });
    if (isAdmin) {
      channel = channel
        .on("postgres_changes", { event: "INSERT", schema: "public", table: "sos_alerts" }, () => { toast.warning("New SOS alert received."); void refreshAdminAlerts(); })
        .on("postgres_changes", { event: "UPDATE", schema: "public", table: "sos_alerts" }, () => { void refreshAdminAlerts(); });
    }
    channel.subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, [isAdmin, refreshAdminAlerts, userId]);

  const handleStartTrip = async () => {
    try {
      const location = await getCurrentLocation();
      const { data, error } = await supabase.from("trips").insert({ user_id: userId, title: tripTitle.trim() || "Bus commute", origin_lat: location.lat, origin_lng: location.lng, status: "active" }).select("*").single();
      if (error) throw error;
      await supabase.from("location_updates").insert({ trip_id: data.id, user_id: userId, latitude: location.lat, longitude: location.lng, accuracy_m: location.accuracy ?? null, speed_mps: location.speed ?? null, heading_deg: location.heading ?? null });
      setCurrentPosition(location);
      lastPositionRef.current = location;
      setActiveTrip(data);
      geofenceTriggeredRef.current = false;
      lastSyncRef.current = 0;
      setSuspiciousEvents([]);
      setSpeedKmh(0);
      alertCooldownRef.current = {};
      toast.success("Trip started. Live tracking is active.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not start trip.");
    }
  };

  const handleStopTrip = async () => {
    if (!activeTrip) return;
    const { error } = await supabase.from("trips").update({ status: "completed", ended_at: new Date().toISOString() }).eq("id", activeTrip.id).eq("user_id", userId);
    if (error) { toast.error("Could not stop the trip."); return; }
    setActiveTrip(null);
    geofenceTriggeredRef.current = false;
    setSpeedKmh(0);
    toast.success("Trip completed.");
  };

  const handleAddContact = async () => {
    if (!contactName.trim()) { toast.error("Contact name is required."); return; }
    const { data, error } = await supabase.from("trusted_contacts").insert({ user_id: userId, name: contactName.trim(), email: contactEmail.trim() || null, phone: contactPhone.trim() || null, relationship: contactRelationship.trim() || null }).select("*").single();
    if (error) { toast.error("Could not add contact."); return; }
    setContacts((previous) => [data, ...previous]);
    setContactName(""); setContactEmail(""); setContactPhone(""); setContactRelationship("");
    toast.success("Trusted contact added.");
  };

  const handleShareTrip = async (contact: Contact) => {
    if (!activeTrip) { toast.error("Start a trip before sharing."); return; }
    const { data, error } = await supabase.from("trip_shares").insert({ trip_id: activeTrip.id, shared_by: userId, contact_id: contact.id, contact_name: contact.name, contact_email: contact.email, contact_phone: contact.phone }).select("share_token").single();
    if (error || !data) { toast.error("Could not create share link."); return; }
    const shareLink = `${window.location.origin}/share/${data.share_token}`;
    setLastSharedLink(shareLink);
    toast.success(`Trip link generated for ${contact.name}.`);
  };

  const handleCopyShareLink = async () => {
    if (!lastSharedLink) return;
    try { await navigator.clipboard.writeText(lastSharedLink); toast.success("Share link copied."); }
    catch { toast.error("Could not copy link."); }
  };

  const handleSOS = async () => {
    try {
      const location = currentPosition ?? (await getCurrentLocation());
      const { error } = await supabase.from("sos_alerts").insert({ user_id: userId, trip_id: activeTrip?.id ?? null, latitude: location.lat, longitude: location.lng, message: "Emergency SOS triggered by user." });
      if (error) throw error;
      setCurrentPosition(location);
      const contactsWithEmail = contacts.filter((c) => c.email);
      if (contactsWithEmail.length > 0) {
        const mapsLink = `https://www.google.com/maps?q=${location.lat},${location.lng}`;
        const time = new Date().toLocaleString();
        await Promise.all(contactsWithEmail.map((contact) =>
          emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, { name: contact.name, email: contact.email, time, message: `🚨 EMERGENCY! ${session.user.email} needs help!\n📍 Location: ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}\n🗺️ Maps: ${mapsLink}\n🕐 Time: ${time}` }, EMAILJS_PUBLIC_KEY)
        ));
        toast.error(`🚨 SOS sent to ${contactsWithEmail.length} contact(s)!`);
      } else {
        toast.error("SOS saved. Add contact emails to send alerts.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not send SOS alert.");
    }
  };

  const handleAlertStatus = async (alertId: string, status: "acknowledged" | "resolved") => {
    const { error } = await supabase.from("sos_alerts").update({ status, acknowledged_by: userId, acknowledged_at: new Date().toISOString() }).eq("id", alertId);
    if (error) { toast.error("Could not update alert status."); return; }
    toast.success(`Alert marked as ${status}.`);
    await refreshAdminAlerts();
  };

  const handleSignOut = async () => {
    const { error } = await supabase.auth.signOut();
    if (error) toast.error("Could not sign out.");
  };

  if (isLoading) {
    return (
      <main className="flex min-h-screen items-center justify-center px-4 py-10">
        <p className="text-muted-foreground">Loading WanderSafe dashboard...</p>
      </main>
    );
  }

  const speedColor = speedKmh > SPEED_LIMIT_KMH ? "text-red-500 font-bold" : speedKmh > 60 ? "text-yellow-500 font-semibold" : "text-green-600";

  return (
    <main className="min-h-screen px-4 py-6 md:px-8 md:py-10">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <header className="rounded-2xl border border-border/80 bg-surface-gradient p-5 shadow-card md:p-6">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-3">
              <Badge variant="secondary" className="gap-2 px-3 py-1 text-xs uppercase tracking-[0.2em]">
                <MapPinned className="h-3.5 w-3.5" />
                WanderSafe Control
              </Badge>
              <h1 className="font-display text-3xl font-bold leading-tight md:text-4xl">WanderSafe</h1>
              <p className="max-w-2xl text-sm text-muted-foreground md:text-base">
                Monitor your bus trip in real-time, notify trusted contacts, and trigger emergency alerts instantly.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Badge variant={activeTrip ? "default" : "outline"}>{activeTrip ? "Trip active" : "No active trip"}</Badge>
              {isAdmin && <Badge>Admin</Badge>}
              <Button variant="outline" size="sm" onClick={handleSignOut}>
                <LogOut className="h-4 w-4" />
                Sign out
              </Button>
            </div>
          </div>

          <div className="mt-5 grid gap-3 md:grid-cols-4">
            <Card className="rounded-xl border-border/70 bg-card/80">
              <CardContent className="p-4">
                <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Traveler</p>
                <p className="mt-1 font-medium">{profile?.full_name || session.user.email || "WanderSafe user"}</p>
              </CardContent>
            </Card>
            <Card className="rounded-xl border-border/70 bg-card/80">
              <CardContent className="p-4">
                <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Trusted contacts</p>
                <p className="mt-1 font-medium">{contacts.length}</p>
              </CardContent>
            </Card>
            <Card className="rounded-xl border-border/70 bg-card/80">
              <CardContent className="p-4">
                <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Geofence radius</p>
                <p className="mt-1 font-medium">{geofenceRadiusKm} km</p>
              </CardContent>
            </Card>
            <Card className="rounded-xl border-border/70 bg-card/80">
              <CardContent className="p-4">
                <p className="text-xs uppercase tracking-[0.16em] text-muted-foreground">Current speed</p>
                <p className={`mt-1 font-bold text-lg ${speedColor}`}>
                  {speedKmh} km/h {speedKmh > SPEED_LIMIT_KMH ? "⚠️" : speedKmh > 0 ? "🟢" : "🔴"}
                </p>
              </CardContent>
            </Card>
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[1.55fr_1fr]">
          <div className="space-y-6">
            <GoogleMapPanel currentPosition={currentPosition} fallbackCenter={tripOrigin} />

            {suspiciousEvents.length > 0 && (
              <Card className="rounded-2xl border-red-300 bg-red-50 shadow-card">
                <CardHeader className="pb-2">
                  <CardTitle className="text-red-600 flex items-center gap-2">
                    <AlertTriangle className="h-5 w-5" />
                    Suspicious activity log
                  </CardTitle>
                  <CardDescription className="text-red-400">Real-time alerts sent to your trusted contacts</CardDescription>
                </CardHeader>
                <CardContent className="space-y-1">
                  {suspiciousEvents.map((event, i) => (
                    <p key={i} className="text-xs text-red-600 border-b border-red-100 pb-1">{event}</p>
                  ))}
                </CardContent>
              </Card>
            )}

            <Card className="rounded-2xl border-border/80 bg-card/95 shadow-card">
              <CardHeader>
                <CardTitle>Trusted contacts</CardTitle>
                <CardDescription>Add people who can receive your live trip link and emergency alerts.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="grid gap-3 sm:grid-cols-2">
                  <Input placeholder="Name" value={contactName} onChange={(event) => setContactName(event.target.value)} />
                  <Input placeholder="Relationship" value={contactRelationship} onChange={(event) => setContactRelationship(event.target.value)} />
                  <Input type="email" placeholder="Email" value={contactEmail} onChange={(event) => setContactEmail(event.target.value)} />
                  <Input placeholder="Phone" value={contactPhone} onChange={(event) => setContactPhone(event.target.value)} />
                </div>
                <Button variant="hero" onClick={handleAddContact} className="w-full sm:w-auto">
                  <UserRound className="h-4 w-4" />
                  Add trusted contact
                </Button>
                <div className="space-y-3">
                  {contacts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No contacts yet.</p>
                  ) : (
                    contacts.map((contact) => (
                      <div key={contact.id} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border/70 bg-secondary/40 p-3">
                        <div>
                          <p className="font-medium">{contact.name}</p>
                          <p className="text-sm text-muted-foreground">{contact.email || contact.phone || contact.relationship || "No details"}</p>
                        </div>
                        <Button variant="outline" size="sm" onClick={() => handleShareTrip(contact)} disabled={!activeTrip}>
                          <Share2 className="h-4 w-4" />
                          Share trip
                        </Button>
                      </div>
                    ))
                  )}
                </div>
              </CardContent>
            </Card>
          </div>

          <div className="space-y-6">
            <Card className="rounded-2xl border-border/80 bg-card/95 shadow-card">
              <CardHeader>
                <CardTitle>Trip controls</CardTitle>
                <CardDescription>Start, monitor, and secure your journey.</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="trip-title">Trip label</Label>
                  <Input id="trip-title" value={tripTitle} onChange={(event) => setTripTitle(event.target.value)} placeholder="Morning bus route" />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="geofence-radius">Geofence radius (km)</Label>
                  <Input id="geofence-radius" type="number" min={1} max={50} value={geofenceRadiusKm} onChange={(event) => setGeofenceRadiusKm(Math.max(1, Number(event.target.value) || 1))} />
                </div>
                <div className="grid gap-2 sm:grid-cols-2">
                  <Button variant="hero" onClick={handleStartTrip} disabled={Boolean(activeTrip)}>
                    <MapPinned className="h-4 w-4" />
                    Start trip
                  </Button>
                  <Button variant="outline" onClick={handleStopTrip} disabled={!activeTrip}>
                    Stop trip
                  </Button>
                </div>
                <Button variant="sos" className="w-full" onClick={handleSOS}>
                  <ShieldAlert className="h-4 w-4" />
                  SOS Emergency
                </Button>

                {lastSharedLink && (
                  <div className="rounded-xl border border-border/70 bg-secondary/40 p-3">
                    <p className="mb-2 text-sm text-muted-foreground">Latest shared link</p>
                    <p className="break-all text-sm">{lastSharedLink}</p>
                    <Button variant="outline" size="sm" className="mt-3" onClick={handleCopyShareLink}>
                      <Copy className="h-4 w-4" />
                      Copy link
                    </Button>
                  </div>
                )}

                {currentPosition && (
                  <div className="rounded-xl border border-border/70 bg-secondary/40 p-3 text-sm space-y-1">
                    <p className="text-muted-foreground">📍 {currentPosition.lat.toFixed(5)}, {currentPosition.lng.toFixed(5)}</p>
                    <p className={speedColor}>🚗 {speedKmh} km/h {speedKmh > SPEED_LIMIT_KMH ? "⚠️ OVERSPEED!" : speedKmh > 60 ? "⚡ Fast" : speedKmh > 0 ? "✅ Normal" : "🔴 Stopped"}</p>
                  </div>
                )}

                {activeTrip && (
                  <div className="rounded-xl border border-blue-200 bg-blue-50 p-3 text-xs space-y-1">
                    <p className="font-semibold text-blue-700">🛡️ Active monitoring</p>
                    <p className="text-blue-600">✅ Overspeed (&gt;{SPEED_LIMIT_KMH} km/h)</p>
                    <p className="text-blue-600">✅ Sudden braking</p>
                    <p className="text-blue-600">✅ Stop for 2+ min</p>
                    <p className="text-blue-600">✅ No movement for 10 min</p>
                    <p className="text-blue-600">✅ GPS signal lost (5 min)</p>
                    <p className="text-blue-600">✅ Route deviation</p>
                    <p className="text-blue-600">✅ Night travel</p>
                  </div>
                )}
              </CardContent>
            </Card>

            {isAdmin && (
              <Card className="rounded-2xl border-border/80 bg-card/95 shadow-card">
                <CardHeader>
                  <CardTitle>Admin alert monitor</CardTitle>
                  <CardDescription>Track and resolve incoming emergency alerts.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  {adminAlerts.length === 0 ? (
                    <p className="text-sm text-muted-foreground">No alerts available.</p>
                  ) : (
                    adminAlerts.map((alert) => (
                      <div key={alert.id} className="rounded-xl border border-border/70 bg-secondary/40 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <AlertTriangle className="h-4 w-4 text-destructive" />
                            <p className="font-medium">{alert.message}</p>
                          </div>
                          <Badge variant={alert.status === "open" ? "destructive" : "secondary"}>{alert.status}</Badge>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">User: {alert.user_id}</p>
                        <p className="text-xs text-muted-foreground">{new Date(alert.created_at).toLocaleString()}</p>
                        <div className="mt-3 flex flex-wrap gap-2">
                          <Button variant="outline" size="sm" onClick={() => handleAlertStatus(alert.id, "acknowledged")} disabled={alert.status !== "open"}>Acknowledge</Button>
                          <Button variant="outline" size="sm" onClick={() => handleAlertStatus(alert.id, "resolved")} disabled={alert.status === "resolved"}>Resolve</Button>
                        </div>
                      </div>
                    ))
                  )}
                </CardContent>
              </Card>
            )}
          </div>
        </section>
      </div>
    </main>
  );
};

export default WanderSafeDashboard;
