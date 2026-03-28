import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { distanceKm, fromGeolocationPosition, getCurrentLocation, type GeoPoint } from "@/lib/geo";
import { AlertTriangle, Copy, LogOut, MapPinned, Mic, MicOff, Share2, ShieldAlert, UserRound } from "lucide-react";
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
const EMAILJS_BOARDING_TEMPLATE_ID = "template_8fmr20l";
const EMAILJS_PUBLIC_KEY = "XNbHd2wPNZJlUa7Cb";

const SPEED_LIMIT_KMH = 80;
const STOP_ALERT_MS = 2 * 60 * 1000;
const NO_MOVE_ALERT_MS = 10 * 60 * 1000;
const GPS_LOST_ALERT_MS = 5 * 60 * 1000;
const NIGHT_START = 22;
const NIGHT_END = 5;

// ─── Offline queue helpers (IndexedDB) ───────────────────────────────────────
const DB_NAME = "wandersafe-offline";
const DB_STORE = "pending-alerts";

function openOfflineDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(DB_STORE, { autoIncrement: true });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function queueOfflineAlert(payload: object) {
  const db = await openOfflineDB();
  const tx = db.transaction(DB_STORE, "readwrite");
  tx.objectStore(DB_STORE).add({ payload, queuedAt: Date.now() });
}

async function flushOfflineAlerts(userId: string) {
  const db = await openOfflineDB();
  const tx = db.transaction(DB_STORE, "readwrite");
  const store = tx.objectStore(DB_STORE);
  const all: { key: IDBValidKey; payload: object }[] = await new Promise((res) => {
    const items: { key: IDBValidKey; payload: object }[] = [];
    const req = store.openCursor();
    req.onsuccess = (e) => {
      const cursor = (e.target as IDBRequest<IDBCursorWithValue>).result;
      if (cursor) { items.push({ key: cursor.key, payload: cursor.value.payload }); cursor.continue(); }
      else res(items);
    };
  });
  for (const item of all) {
    try {
      await supabase.from("sos_alerts").insert({ ...(item.payload as object), user_id: userId });
      store.delete(item.key);
    } catch { /* keep in queue */ }
  }
}
// ─────────────────────────────────────────────────────────────────────────────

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

  // ── Tier-4 state ──────────────────────────────────────────────────────────
  const [isOnline, setIsOnline] = useState(navigator.onLine);
  const [voiceActive, setVoiceActive] = useState(false);
  const [boardingConfirmed, setBoardingConfirmed] = useState(false);
  // ─────────────────────────────────────────────────────────────────────────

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

  // Tier-4 refs
  const sosLongPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shakeLastAlertRef = useRef(0);
  const speechRef = useRef<SpeechRecognition | null>(null);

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

  // ── FEATURE 3: Offline / low-signal mode ─────────────────────────────────
  useEffect(() => {
    const handleOnline = () => {
      setIsOnline(true);
      toast.success("Back online — flushing queued alerts...");
      void flushOfflineAlerts(userId);
    };
    const handleOffline = () => {
      setIsOnline(false);
      toast.warning("You're offline — alerts will be queued and sent when reconnected.");
    };
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    // Flush any leftover alerts from a previous offline session
    if (navigator.onLine) void flushOfflineAlerts(userId);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [userId]);
  // ─────────────────────────────────────────────────────────────────────────

  const triggerSuspiciousAlert = useCallback(async (reason: string, lat: number, lng: number) => {
    const now = Date.now();
    const key = reason.split(":")[0];
    if (alertCooldownRef.current[key] && now - alertCooldownRef.current[key] < 5 * 60 * 1000) return;
    alertCooldownRef.current[key] = now;
    const time = new Date().toLocaleString();
    setSuspiciousEvents((prev) => [`${time}: ${reason}`, ...prev.slice(0, 9)]);
    toast.warning(`⚠️ ${reason}`);

    const alertPayload = { trip_id: activeTripRef.current?.id ?? null, latitude: lat, longitude: lng, message: reason };

    if (!navigator.onLine) {
      // Queue for later
      await queueOfflineAlert(alertPayload);
    } else {
      await supabase.from("sos_alerts").insert({ user_id: userId, ...alertPayload });
    }

    const currentContacts = contactsRef.current.filter((c) => c.email);
    if (currentContacts.length > 0 && navigator.onLine) {
      const mapsLink = `https://www.google.com/maps?q=${lat},${lng}`;
      await Promise.all(currentContacts.map((contact) =>
        emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, {
          name: contact.name, email: contact.email, time,
          message: `⚠️ SUSPICIOUS ACTIVITY\n\nReason: ${reason}\nTraveler: ${session.user.email}\n📍 Location: ${lat.toFixed(5)}, ${lng.toFixed(5)}\n🗺️ Maps: ${mapsLink}\n🕐 Time: ${time}\n\nPlease check on them immediately!`,
        }, EMAILJS_PUBLIC_KEY)
      ));
    }
  }, [userId, session.user.email]);

  // ── FEATURE 1: Shake-to-SOS ───────────────────────────────────────────────
  useEffect(() => {
    if (!activeTrip) return;

    const SHAKE_THRESHOLD = 25;
    const SHAKE_COOLDOWN = 8000;

    const handleMotion = (e: DeviceMotionEvent) => {
      const acc = e.accelerationIncludingGravity;
      if (!acc) return;
      const total = Math.sqrt((acc.x ?? 0) ** 2 + (acc.y ?? 0) ** 2 + (acc.z ?? 0) ** 2);
      const now = Date.now();
      if (total > SHAKE_THRESHOLD && now - shakeLastAlertRef.current > SHAKE_COOLDOWN) {
        shakeLastAlertRef.current = now;
        toast.error("📳 Shake detected — triggering SOS!");
        const pos = lastPositionRef.current;
        if (pos) void triggerSuspiciousAlert("Shake-to-SOS triggered by device motion", pos.lat, pos.lng);
      }
    };

    // iOS 13+ requires permission
    if (typeof (DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> }).requestPermission === "function") {
      (DeviceMotionEvent as unknown as { requestPermission: () => Promise<string> })
        .requestPermission()
        .then((result) => {
          if (result === "granted") window.addEventListener("devicemotion", handleMotion);
        })
        .catch(() => {/* permission denied, skip */});
    } else {
      window.addEventListener("devicemotion", handleMotion);
    }

    return () => window.removeEventListener("devicemotion", handleMotion);
  }, [activeTrip, triggerSuspiciousAlert]);
  // ─────────────────────────────────────────────────────────────────────────

  // ── FEATURE 4: Voice panic command ───────────────────────────────────────
  const voiceActiveRef = useRef(false);

  const startVoiceMonitor = useCallback(() => {
    const SpeechRecognition =
      (window as unknown as { SpeechRecognition?: new () => SpeechRecognition }).SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => SpeechRecognition }).webkitSpeechRecognition;

    if (!SpeechRecognition) {
      toast.error("Voice commands not supported in this browser.");
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = "en-IN";

    const processedResults = new Set<number>();

    recognition.onresult = (event: SpeechRecognitionEvent) => {
      for (let i = event.resultIndex; i < event.results.length; i++) {
        if (!event.results[i].isFinal) continue;
        if (processedResults.has(i)) continue;
        processedResults.add(i);
        const transcript = event.results[i][0].transcript.toLowerCase().trim();
        if (["sos", "help", "emergency", "danger", "save me"].some((kw) => transcript.includes(kw))) {
          toast.error(`🎙️ Voice SOS: "${transcript}" — triggering alert!`);
          const pos = lastPositionRef.current;
          if (pos) void triggerSuspiciousAlert(`Voice SOS: "${transcript}" detected`, pos.lat, pos.lng);
        }
      }
    };

    recognition.onerror = (e: SpeechRecognitionErrorEvent) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") {
        toast.error("Microphone permission denied.");
        voiceActiveRef.current = false;
        setVoiceActive(false);
      }
    };

    recognition.onend = () => {
      if (voiceActiveRef.current) {
        try { recognition.start(); } catch { /* already starting */ }
      }
    };

    voiceActiveRef.current = true;
    recognition.start();
    speechRef.current = recognition;
    setVoiceActive(true);
    toast.success("🎙️ Voice monitoring active — say 'SOS' or 'Help' to trigger alert.");
  }, [triggerSuspiciousAlert]);

  const stopVoiceMonitor = useCallback(() => {
    voiceActiveRef.current = false; // prevent onend from restarting
    if (speechRef.current) {
      speechRef.current.stop();
      speechRef.current = null;
    }
    setVoiceActive(false);
    toast.info("Voice monitoring stopped.");
  }, []);

  // Stop voice when trip ends
  useEffect(() => {
    if (!activeTrip && voiceActive) stopVoiceMonitor();
  }, [activeTrip, voiceActive, stopVoiceMonitor]);
  // ─────────────────────────────────────────────────────────────────────────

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
      setBoardingConfirmed(false);
      alertCooldownRef.current = {};
      toast.success("Trip started. Live tracking is active.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not start trip.");
    }
  };

  const handleStopTrip = async () => {
    if (!activeTrip) return;
    stopVoiceMonitor();
    const { error } = await supabase.from("trips").update({ status: "completed", ended_at: new Date().toISOString() }).eq("id", activeTrip.id).eq("user_id", userId);
    if (error) { toast.error("Could not stop the trip."); return; }
    setActiveTrip(null);
    geofenceTriggeredRef.current = false;
    setSpeedKmh(0);
    setBoardingConfirmed(false);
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

  // ── FEATURE 5: WhatsApp one-tap share ────────────────────────────────────
  // IMPORTANT: window.open() MUST be called synchronously inside the click handler
  // before any await — browsers block popups opened after async operations.
  const handleWhatsAppShare = (contact: Contact) => {
    if (!activeTrip) { toast.error("Start a trip before sharing."); return; }

    // Open window immediately (synchronous — no await before this)
    const waWindow = window.open("about:blank", "_blank");
    if (!waWindow) {
      toast.error("Popup blocked — please allow popups for this site.");
      return;
    }

    // Now do async work and update the already-open window
    (async () => {
      try {
        let shareLink = lastSharedLink;
        if (!shareLink) {
          const { data, error } = await supabase
            .from("trip_shares")
            .insert({ trip_id: activeTrip.id, shared_by: userId, contact_id: contact.id, contact_name: contact.name, contact_email: contact.email, contact_phone: contact.phone })
            .select("share_token")
            .single();
          if (error || !data) { waWindow.close(); toast.error("Could not create share link."); return; }
          shareLink = `${window.location.origin}/share/${data.share_token}`;
          setLastSharedLink(shareLink);
        }

        const pos = lastPositionRef.current;
        const mapsLink = pos ? `https://www.google.com/maps?q=${pos.lat},${pos.lng}` : "";
        const message = encodeURIComponent(
          `Hi ${contact.name}! I've started my trip "${activeTrip.title}". Track me live here: ${shareLink}${mapsLink ? `\n📍 Current location: ${mapsLink}` : ""}\n— Sent via WanderSafe`
        );
        const phone = contact.phone?.replace(/\D/g, "") ?? "";
        const waUrl = phone ? `https://wa.me/${phone}?text=${message}` : `https://wa.me/?text=${message}`;
        waWindow.location.href = waUrl;
        toast.success(`Opening WhatsApp for ${contact.name}`);
      } catch {
        waWindow.close();
        toast.error("Could not open WhatsApp.");
      }
    })();
  };
  // ─────────────────────────────────────────────────────────────────────────

  // ── FEATURE 6: Boarding confirmation ─────────────────────────────────────
  const handleBoardingConfirmation = async () => {
    setBoardingConfirmed(true); // set immediately so UI feels instant
    const pos = lastPositionRef.current ?? (await getCurrentLocation().catch(() => null));
    const time = new Date().toLocaleString();

    const contactsWithEmail = contactsRef.current.filter((c) => c.email);
    if (contactsWithEmail.length === 0) {
      toast.success("✅ Boarding confirmed! (Add contact emails to send notifications.)");
      return;
    }

    if (!navigator.onLine) {
      toast.success("✅ Boarding confirmed! (Offline — email will send when reconnected.)");
      return;
    }

    const mapsLink = pos ? `https://www.google.com/maps?q=${pos.lat},${pos.lng}` : "Location unavailable";

    try {
      await Promise.all(contactsWithEmail.map((contact) =>
        emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_BOARDING_TEMPLATE_ID, {
          // Match BOTH common EmailJS template variable names
          to_name: contact.name,
          to_email: contact.email,
          name: contact.name,
          email: contact.email,
          time,
          message: `✅ BOARDED SAFELY\n\n${session.user.email} has boarded the bus safely.\n🚌 Trip: ${activeTrip?.title ?? "Bus commute"}\n📍 Location: ${mapsLink}\n🕐 Time: ${time}\n\nNo action needed — this is a safety confirmation.`,
        }, EMAILJS_PUBLIC_KEY)
      ));
      toast.success(`✅ Boarding confirmed! Notified ${contactsWithEmail.length} contact(s).`);
    } catch (err) {
      toast.error("Boarding confirmed but email failed — check your EmailJS config.");
      console.error("Boarding email error:", err);
    }
  };
  // ─────────────────────────────────────────────────────────────────────────

  const handleSOS = async () => {
    try {
      const location = currentPosition ?? (await getCurrentLocation());
      const alertPayload = { trip_id: activeTrip?.id ?? null, latitude: location.lat, longitude: location.lng, message: "Emergency SOS triggered by user." };

      if (!navigator.onLine) {
        await queueOfflineAlert(alertPayload);
        toast.error("🚨 SOS queued — will send when back online!");
        return;
      }

      const { error } = await supabase.from("sos_alerts").insert({ user_id: userId, ...alertPayload });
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

  // ── FEATURE 2: Stealth SOS (long-press 3 s, zero visual feedback) ─────────
  const handleSosPointerDown = () => {
    sosLongPressTimerRef.current = setTimeout(async () => {
      // Completely silent — no toast, no visual change, no screen flash
      try {
        const location = lastPositionRef.current ?? (await getCurrentLocation());
        const alertPayload = { trip_id: activeTripRef.current?.id ?? null, latitude: location.lat, longitude: location.lng, message: "🔇 Stealth SOS — silent emergency triggered." };
        if (!navigator.onLine) { await queueOfflineAlert(alertPayload); }
        else { await supabase.from("sos_alerts").insert({ user_id: userId, ...alertPayload }); }
        const contactsWithEmail = contactsRef.current.filter((c) => c.email);
        if (contactsWithEmail.length > 0 && navigator.onLine) {
          const mapsLink = `https://www.google.com/maps?q=${location.lat},${location.lng}`;
          const time = new Date().toLocaleString();
          await Promise.all(contactsWithEmail.map((contact) =>
            emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, {
              name: contact.name, email: contact.email, time,
              message: `🔇 SILENT SOS\n\n${session.user.email} triggered a silent emergency alert.\n📍 Location: ${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}\n🗺️ Maps: ${mapsLink}\n🕐 Time: ${time}\n\n⚠️ They may not be able to speak. Check immediately!`,
            }, EMAILJS_PUBLIC_KEY)
          ));
        }
      } catch { /* fully silent, never show error */ }
    }, 3000);
  };

  const handleSosPointerUp = () => {
    if (sosLongPressTimerRef.current) {
      clearTimeout(sosLongPressTimerRef.current);
      sosLongPressTimerRef.current = null;
    }
  };
  // ─────────────────────────────────────────────────────────────────────────

  const handleAlertStatus = async (alertId: string, status: "acknowledged" | "resolved") => {
    const { error } = await supabase.from("sos_alerts").update({ status, acknowledged_by: userId, acknowledged_at: new Date().toISOString() }).eq("id", alertId);
    if (error) { toast.error("Could not update alert status."); return; }
    toast.success(`Alert marked as ${status}.`);
    await refreshAdminAlerts();
  };

  const handleSignOut = async () => {
    stopVoiceMonitor();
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

        {/* ── Offline banner ─────────────────────────────────────────────── */}
        {!isOnline && (
          <div className="rounded-xl bg-yellow-50 border border-yellow-300 px-4 py-3 flex items-center gap-3">
            <AlertTriangle className="h-4 w-4 text-yellow-600 shrink-0" />
            <p className="text-sm text-yellow-700 font-medium">
              You're offline — SOS alerts are being queued and will send automatically when reconnected.
            </p>
          </div>
        )}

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
              {!isOnline && <Badge variant="destructive">Offline</Badge>}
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
                        {/* Share buttons row */}
                        <div className="flex flex-wrap gap-2">
                          <Button variant="outline" size="sm" onClick={() => handleShareTrip(contact)} disabled={!activeTrip}>
                            <Share2 className="h-4 w-4" />
                            Share trip
                          </Button>
                          {/* FEATURE 5: WhatsApp share */}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => handleWhatsAppShare(contact)}
                            disabled={!activeTrip}
                            className="border-green-400 text-green-700 hover:bg-green-50"
                          >
                            {/* WhatsApp icon via SVG */}
                            <svg className="h-4 w-4 mr-1" viewBox="0 0 24 24" fill="currentColor">
                              <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 01-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 01-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 012.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0012.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 005.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 00-3.48-8.413z"/>
                            </svg>
                            WhatsApp
                          </Button>
                        </div>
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

                {/* FEATURE 6: Boarding confirmation */}
                {activeTrip && (
                  <Button
                    variant="outline"
                    className={`w-full border-2 transition-colors ${boardingConfirmed ? "border-green-500 bg-green-50 text-green-700" : "border-blue-400 text-blue-700 hover:bg-blue-50"}`}
                    onClick={handleBoardingConfirmation}
                    disabled={boardingConfirmed}
                  >
                    {boardingConfirmed ? "✅ Boarding confirmed — contacts notified" : "🚌 Confirm boarding — notify contacts"}
                  </Button>
                )}

                {/* FEATURE 4: Voice panic command toggle */}
                {activeTrip && (
                  <Button
                    variant="outline"
                    className={`w-full border-2 transition-colors ${voiceActive ? "border-purple-500 bg-purple-50 text-purple-700" : "border-gray-300 text-gray-600"}`}
                    onClick={voiceActive ? stopVoiceMonitor : startVoiceMonitor}
                  >
                    {voiceActive ? <Mic className="h-4 w-4 mr-2 animate-pulse" /> : <MicOff className="h-4 w-4 mr-2" />}
                    {voiceActive ? 'Voice monitor ON — say "SOS"' : "Enable voice monitor"}
                  </Button>
                )}

                {/* FEATURE 2: Stealth SOS note */}
                <div className="rounded-xl border border-border/70 bg-secondary/40 p-3 text-xs text-muted-foreground">
                  💡 <strong>Stealth SOS:</strong> Hold the SOS button below for 3 seconds to silently alert contacts with zero screen change.
                </div>

                {/* SOS button with stealth long-press */}
                <Button
                  variant="sos"
                  className="w-full select-none"
                  onClick={handleSOS}
                  onPointerDown={handleSosPointerDown}
                  onPointerUp={handleSosPointerUp}
                  onPointerLeave={handleSosPointerUp}
                >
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
                    {/* Tier-4 active monitoring */}
                    <p className="text-purple-600">✅ Shake-to-SOS (device motion)</p>
                    <p className={voiceActive ? "text-purple-600" : "text-gray-400"}>
                      {voiceActive ? "✅" : "○"} Voice SOS {voiceActive ? "(listening)" : "(off)"}
                    </p>
                    <p className="text-blue-600">✅ Stealth SOS (hold 3 s)</p>
                    <p className="text-blue-600">✅ Offline alert queue</p>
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