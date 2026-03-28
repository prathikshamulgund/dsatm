import React, { useEffect, useState, useRef, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";
import emailjs from "@emailjs/browser";
 
// ── types ──────────────────────────────────────────────────────────────────
interface CCTVFeed {
  id: number;
  label: string;
  location: string;
  alert: AlertType | null;
  alertTime: string | null;
  alertCount: number;
}
type AlertType = "motion" | "crowd" | "after-hours";
type Severity = "critical" | "high" | "medium" | "low";
interface LiveAlert {
  id: number;
  cameraId: number;
  cameraLabel: string;
  type: AlertType;
  severity: Severity;
  message: string;
  time: string;
  reported: boolean;
}
interface DBAlert {
  id: string;
  user_id: string;
  message: string;
  latitude: number;
  longitude: number;
  created_at: string;
  status?: string;
}
interface Trip {
  id: string;
  user_id: string;
  title: string;
  status: string;
  started_at: string;
}
interface Profile {
  id: string;
  full_name: string;
}
 
// ── helpers ────────────────────────────────────────────────────────────────
const EMAILJS_SERVICE_ID = "service_eusauy9";
const EMAILJS_TEMPLATE_ID = "template_ka6g0uq";
const EMAILJS_PUBLIC_KEY = "XNbHd2wPNZJlUa7Cb";
const POLICE_EMAIL = "police.control@example.com"; // change to real authority email
 
const ALERT_MESSAGES: Record<AlertType, string[]> = {
  motion: ["Sudden movement detected", "Rapid motion in frame", "Unexpected movement"],
  crowd: ["Large crowd gathering", "Crowd density high", "Unusual crowd formation"],
  "after-hours": ["Movement after hours", "Unauthorised after-hours access", "Late-night activity detected"],
};
const ALERT_COLORS: Record<AlertType, string> = {
  motion: "#f59e0b",
  crowd: "#ef4444",
  "after-hours": "#8b5cf6",
};
const ALERT_ICONS: Record<AlertType, string> = {
  motion: "⚡",
  crowd: "👥",
  "after-hours": "🌙",
};
 
// Severity mapping
const SEVERITY_FOR: Record<AlertType, Severity> = {
  crowd: "critical",
  "after-hours": "high",
  motion: "medium",
};
const SEVERITY_COLOR: Record<Severity, string> = {
  critical: "#ef4444",
  high: "#f97316",
  medium: "#f59e0b",
  low: "#22c55e",
};
const SEVERITY_BG: Record<Severity, string> = {
  critical: "rgba(239,68,68,0.12)",
  high: "rgba(249,115,22,0.10)",
  medium: "rgba(245,158,11,0.10)",
  low: "rgba(34,197,94,0.08)",
};
 
const INITIAL_FEEDS: CCTVFeed[] = [
  { id: 0, label: "Main Entrance", location: "Block A", alert: null, alertTime: null, alertCount: 0 },
  { id: 1, label: "Lobby", location: "Ground Floor", alert: null, alertTime: null, alertCount: 0 },
  { id: 2, label: "Parking Lot", location: "Basement", alert: null, alertTime: null, alertCount: 0 },
  { id: 3, label: "Corridor 1", location: "Floor 2", alert: null, alertTime: null, alertCount: 0 },
  { id: 4, label: "Server Room", location: "Floor 3", alert: null, alertTime: null, alertCount: 0 },
  { id: 5, label: "Rear Exit", location: "Block B", alert: null, alertTime: null, alertCount: 0 },
];
 
function randomBetween(a: number, b: number) { return Math.floor(Math.random() * (b - a + 1)) + a; }
function pickRandom<T>(arr: T[]): T { return arr[Math.floor(Math.random() * arr.length)]; }
function isAfterHours() { const h = new Date().getHours(); return h >= 22 || h < 6; }
function nowStr() { return new Date().toLocaleTimeString("en-IN", { hour12: true }); }
 
// ── CCTV Canvas Hook ───────────────────────────────────────────────────────
function useCCTVCanvas(canvasRef: React.RefObject<HTMLCanvasElement>, feedId: number, hasAlert: boolean) {
  const frameRef = useRef(0);
  const noiseRef = useRef<number[][]>([]);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d")!;
    const W = canvas.width, H = canvas.height;
    if (!noiseRef.current.length)
      noiseRef.current = Array.from({ length: 20 }, () => Array.from({ length: 20 }, () => Math.random()));
    const hues = [200, 160, 280, 30, 340, 100];
    const baseHue = hues[feedId % hues.length];
    let raf: number;
    function draw() {
      frameRef.current++;
      const f = frameRef.current;
      const grad = ctx.createLinearGradient(0, 0, W, H);
      grad.addColorStop(0, `hsl(${baseHue},25%,8%)`);
      grad.addColorStop(1, `hsl(${baseHue + 30},20%,4%)`);
      ctx.fillStyle = grad; ctx.fillRect(0, 0, W, H);
      noiseRef.current.forEach((row, ry) => {
        row.forEach((_v, rx) => {
          if (Math.random() < 0.05) noiseRef.current[ry][rx] = Math.random();
          ctx.fillStyle = `rgba(255,255,255,${noiseRef.current[ry][rx] * 0.07})`;
          ctx.fillRect((rx / 20) * W, (ry / 20) * H, W / 20 + 1, H / 20 + 1);
        });
      });
      for (let y = 0; y < H; y += 4) { ctx.fillStyle = "rgba(0,0,0,0.18)"; ctx.fillRect(0, y, W, 1); }
      const scanY = ((f * 1.5) % (H + 20)) - 10;
      const sg = ctx.createLinearGradient(0, scanY - 4, 0, scanY + 4);
      sg.addColorStop(0, "rgba(255,255,255,0)"); sg.addColorStop(0.5, "rgba(255,255,255,0.06)"); sg.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = sg; ctx.fillRect(0, scanY - 4, W, 8);
      const numBlobs = feedId % 3 === 0 ? 3 : feedId % 2 === 0 ? 2 : 1;
      for (let i = 0; i < numBlobs; i++) {
        const spd = 0.3 + i * 0.15;
        const bx = ((f * spd * (i % 2 === 0 ? 1 : -1) + i * 80) % W + W) % W;
        const by = H * 0.4 + Math.sin(f * 0.02 + i) * H * 0.15;
        const bg = ctx.createRadialGradient(bx, by, 2, bx, by, 22);
        bg.addColorStop(0, `hsla(${baseHue},60%,70%,0.55)`); bg.addColorStop(1, `hsla(${baseHue},40%,40%,0)`);
        ctx.fillStyle = bg; ctx.beginPath(); ctx.ellipse(bx, by, 14, 28, 0, 0, Math.PI * 2); ctx.fill();
      }
      const vig = ctx.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, H * 0.85);
      vig.addColorStop(0, "rgba(0,0,0,0)"); vig.addColorStop(1, "rgba(0,0,0,0.65)");
      ctx.fillStyle = vig; ctx.fillRect(0, 0, W, H);
      if (hasAlert) {
        const fl = Math.sin(f * 0.3) * 0.5 + 0.5;
        ctx.fillStyle = `rgba(220,30,30,${0.13 * fl})`; ctx.fillRect(0, 0, W, H);
        ctx.strokeStyle = `rgba(255,50,50,${0.6 + 0.4 * fl})`; ctx.lineWidth = 3; ctx.strokeRect(2, 2, W - 4, H - 4);
      }
      ctx.font = "bold 9px 'Courier New'"; ctx.fillStyle = "rgba(255,255,255,0.65)";
      ctx.fillText(new Date().toLocaleString("en-IN"), 6, H - 6);
      if (f % 60 < 40) {
        ctx.beginPath(); ctx.arc(W - 14, 12, 4, 0, Math.PI * 2);
        ctx.fillStyle = hasAlert ? "#ff2222" : "#22ff55"; ctx.fill();
        ctx.font = "bold 8px 'Courier New'"; ctx.fillStyle = hasAlert ? "#ff6666" : "#88ffaa";
        ctx.fillText("REC", W - 36, 16);
      }
      raf = requestAnimationFrame(draw);
    }
    draw();
    return () => cancelAnimationFrame(raf);
  }, [canvasRef, feedId, hasAlert]);
}
 
// ── Camera Tile ────────────────────────────────────────────────────────────
function CameraTile({ feed }: { feed: CCTVFeed }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useCCTVCanvas(canvasRef, feed.id, !!feed.alert);
  return (
    <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: feed.alert ? "2px solid #ef4444" : "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden", boxShadow: feed.alert ? "0 0 24px rgba(239,68,68,0.35)" : "0 4px 16px rgba(0,0,0,0.5)", transition: "all 0.3s", fontFamily: "'Courier New', monospace" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 12px", background: "rgba(6,10,16,0.9)", borderBottom: "1px solid #1e2d3d" }}>
        <span style={{ color: "#7dd3fc", fontSize: 10, fontWeight: 700, letterSpacing: 1.5 }}>CAM {String(feed.id + 1).padStart(2, "0")} — {feed.label}</span>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          {feed.alertCount > 0 && <span style={{ background: "#7f1d1d", color: "#fca5a5", fontSize: 8, padding: "1px 5px", borderRadius: 3, fontWeight: 700 }}>{feed.alertCount} alerts</span>}
          <span style={{ color: "#334155", fontSize: 9, background: "#0f172a", padding: "1px 6px", borderRadius: 3 }}>{feed.location}</span>
        </div>
      </div>
      <canvas ref={canvasRef} width={320} height={190} style={{ width: "100%", display: "block" }} />
      <div style={{ padding: "5px 10px", background: "rgba(6,10,16,0.8)", borderTop: "1px solid #1e2d3d", display: "flex", alignItems: "center", gap: 6, minHeight: 28 }}>
        {feed.alert ? (
          <>
            <span style={{ fontSize: 11 }}>{ALERT_ICONS[feed.alert]}</span>
            <span style={{ color: ALERT_COLORS[feed.alert], fontSize: 10, fontWeight: 700, letterSpacing: 1 }}>{feed.alert.toUpperCase()} DETECTED</span>
            <span style={{ color: "#475569", fontSize: 9, marginLeft: "auto" }}>{feed.alertTime}</span>
          </>
        ) : (
          <span style={{ color: "#1e3a2e", fontSize: 9, letterSpacing: 1 }}>● CLEAR</span>
        )}
      </div>
    </div>
  );
}
 
// ── Stat Card ──────────────────────────────────────────────────────────────
function StatCard({ label, value, accent, sub }: { label: string; value: string | number; accent?: string; sub?: string }) {
  return (
    <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, padding: "14px 18px", display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ color: "#475569", fontSize: 9, letterSpacing: 2, textTransform: "uppercase", fontFamily: "'Courier New', monospace" }}>{label}</span>
      <span style={{ color: accent || "#f1f5f9", fontSize: 22, fontWeight: 800, fontFamily: "'Courier New', monospace" }}>{value}</span>
      {sub && <span style={{ color: "#334155", fontSize: 9, fontFamily: "'Courier New', monospace" }}>{sub}</span>}
    </div>
  );
}
 
// ── Severity Badge ─────────────────────────────────────────────────────────
function SeverityBadge({ severity }: { severity: Severity }) {
  return (
    <span style={{ background: SEVERITY_BG[severity], color: SEVERITY_COLOR[severity], border: `1px solid ${SEVERITY_COLOR[severity]}44`, fontSize: 8, padding: "2px 8px", borderRadius: 3, fontWeight: 700, letterSpacing: 1, fontFamily: "'Courier New', monospace" }}>
      {severity.toUpperCase()}
    </span>
  );
}
 
// ── Report Modal ───────────────────────────────────────────────────────────
function ReportModal({ alert, onClose }: { alert: LiveAlert | DBAlert | null; onClose: () => void }) {
  const [authorityEmail, setAuthorityEmail] = useState(POLICE_EMAIL);
  const [customNote, setCustomNote] = useState("");
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
 
  if (!alert) return null;
 
  const isLive = "cameraLabel" in alert;
  const time = isLive ? (alert as LiveAlert).time : new Date((alert as DBAlert).created_at).toLocaleString("en-IN");
  const location = isLive ? `Camera: ${(alert as LiveAlert).cameraLabel}` : `GPS: ${(alert as DBAlert).latitude?.toFixed(5)}, ${(alert as DBAlert).longitude?.toFixed(5)}`;
  const message = isLive ? (alert as LiveAlert).message : (alert as DBAlert).message;
  const mapsLink = !isLive ? `https://www.google.com/maps?q=${(alert as DBAlert).latitude},${(alert as DBAlert).longitude}` : null;
 
  const reportText = `
OFFICIAL INCIDENT REPORT — WANDERSAFE
=======================================
Generated: ${new Date().toLocaleString("en-IN")}
Reported by: WanderSafe Admin Console
 
INCIDENT DETAILS
----------------
Type: ${isLive ? (alert as LiveAlert).type.toUpperCase() : "SOS EMERGENCY"}
Severity: ${isLive ? SEVERITY_FOR[(alert as LiveAlert).type].toUpperCase() : "CRITICAL"}
Location: ${location}
${mapsLink ? `Maps Link: ${mapsLink}` : ""}
Time: ${time}
Description: ${message}
 
${customNote ? `ADDITIONAL NOTES\n----------------\n${customNote}` : ""}
 
ACTION REQUESTED
----------------
Please investigate the above incident immediately.
This report was generated automatically by WanderSafe Safety Platform.
 
=======================================
WanderSafe | Automated Safety System
`.trim();
 
  const handleSend = async () => {
    setSending(true);
    try {
      await emailjs.send(EMAILJS_SERVICE_ID, EMAILJS_TEMPLATE_ID, {
        to_name: "Authority",
        to_email: authorityEmail,
        name: "WanderSafe Admin",
        email: authorityEmail,
        time: new Date().toLocaleString("en-IN"),
        message: reportText,
      }, EMAILJS_PUBLIC_KEY);
      setSent(true);
    } catch {
      alert("Failed to send report. Check EmailJS config.");
    } finally {
      setSending(false);
    }
  };
 
  const handleDownload = () => {
    const blob = new Blob([reportText], { type: "text/plain" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `incident-report-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  };
 
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,0.85)", zIndex: 500, display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
      <div style={{ background: "#0d1117", border: "1px solid #ef4444", borderRadius: 12, width: "100%", maxWidth: 560, fontFamily: "'Courier New', monospace", overflow: "hidden" }}>
        <div style={{ background: "#7f1d1d", padding: "14px 20px", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ color: "#fca5a5", fontWeight: 900, fontSize: 12, letterSpacing: 2 }}>🚔 REPORT TO AUTHORITY</span>
          <button onClick={onClose} style={{ background: "none", border: "none", color: "#f87171", fontSize: 18, cursor: "pointer" }}>×</button>
        </div>
 
        <div style={{ padding: 20, display: "flex", flexDirection: "column", gap: 14 }}>
          {/* Report preview */}
          <div style={{ background: "#060c16", border: "1px solid #1e2d3d", borderRadius: 8, padding: 14 }}>
            <p style={{ color: "#475569", fontSize: 9, letterSpacing: 2, margin: "0 0 8px" }}>INCIDENT REPORT PREVIEW</p>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8, fontSize: 10 }}>
              <div><span style={{ color: "#334155" }}>Type: </span><span style={{ color: "#f87171", fontWeight: 700 }}>{isLive ? (alert as LiveAlert).type.toUpperCase() : "SOS EMERGENCY"}</span></div>
              <div><span style={{ color: "#334155" }}>Severity: </span><span style={{ color: SEVERITY_COLOR[isLive ? SEVERITY_FOR[(alert as LiveAlert).type] : "critical"], fontWeight: 700 }}>{isLive ? SEVERITY_FOR[(alert as LiveAlert).type].toUpperCase() : "CRITICAL"}</span></div>
              <div style={{ gridColumn: "1/-1" }}><span style={{ color: "#334155" }}>Location: </span><span style={{ color: "#94a3b8" }}>{location}</span></div>
              <div style={{ gridColumn: "1/-1" }}><span style={{ color: "#334155" }}>Description: </span><span style={{ color: "#cbd5e1" }}>{message}</span></div>
              <div><span style={{ color: "#334155" }}>Time: </span><span style={{ color: "#94a3b8" }}>{time}</span></div>
            </div>
          </div>
 
          {/* Authority email */}
          <div>
            <p style={{ color: "#475569", fontSize: 9, letterSpacing: 2, margin: "0 0 6px" }}>AUTHORITY EMAIL</p>
            <input
              value={authorityEmail}
              onChange={(e) => setAuthorityEmail(e.target.value)}
              style={{ width: "100%", background: "#060c16", border: "1px solid #1e2d3d", borderRadius: 6, padding: "8px 12px", color: "#cbd5e1", fontSize: 11, fontFamily: "'Courier New', monospace", boxSizing: "border-box" }}
              placeholder="police@example.com"
            />
          </div>
 
          {/* Additional notes */}
          <div>
            <p style={{ color: "#475569", fontSize: 9, letterSpacing: 2, margin: "0 0 6px" }}>ADDITIONAL NOTES (OPTIONAL)</p>
            <textarea
              value={customNote}
              onChange={(e) => setCustomNote(e.target.value)}
              rows={3}
              style={{ width: "100%", background: "#060c16", border: "1px solid #1e2d3d", borderRadius: 6, padding: "8px 12px", color: "#cbd5e1", fontSize: 11, fontFamily: "'Courier New', monospace", resize: "vertical", boxSizing: "border-box" }}
              placeholder="Any additional details for the authority..."
            />
          </div>
 
          {/* Actions */}
          {sent ? (
            <div style={{ background: "rgba(34,197,94,0.1)", border: "1px solid #14532d", borderRadius: 8, padding: "12px 16px", textAlign: "center", color: "#4ade80", fontSize: 11, fontWeight: 700 }}>
              ✅ Report sent to {authorityEmail}
            </div>
          ) : (
            <div style={{ display: "flex", gap: 10 }}>
              <button onClick={handleSend} disabled={sending} style={{ flex: 1, background: "#7f1d1d", color: "#fca5a5", border: "1px solid #ef4444", borderRadius: 6, padding: "10px", fontSize: 10, fontWeight: 700, cursor: sending ? "not-allowed" : "pointer", letterSpacing: 1, fontFamily: "'Courier New', monospace" }}>
                {sending ? "SENDING..." : "📧 SEND TO AUTHORITY"}
              </button>
              <button onClick={handleDownload} style={{ flex: 1, background: "#0c1a2e", color: "#38bdf8", border: "1px solid #1e3a5f", borderRadius: 6, padding: "10px", fontSize: 10, fontWeight: 700, cursor: "pointer", letterSpacing: 1, fontFamily: "'Courier New', monospace" }}>
                ⬇ DOWNLOAD REPORT
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
 
// ── Main AdminPanel ────────────────────────────────────────────────────────
export default function AdminPanel() {
  const navigate = useNavigate();
  const [users, setUsers] = useState<Profile[]>([]);
  const [dbAlerts, setDbAlerts] = useState<DBAlert[]>([]);
  const [trips, setTrips] = useState<Trip[]>([]);
  const [liveAlerts, setLiveAlerts] = useState<LiveAlert[]>([]);
  const [globalAlarm, setGlobalAlarm] = useState(false);
  const [alarmDismissed, setAlarmDismissed] = useState(false);
  const [feeds, setFeeds] = useState<CCTVFeed[]>(INITIAL_FEEDS);
  const [activeTab, setActiveTab] = useState<"cctv" | "analytics" | "users" | "trips" | "sos">("cctv");
  const [clock, setClock] = useState(new Date().toLocaleString("en-IN"));
  const [severityFilter, setSeverityFilter] = useState<Severity | "all">("all");
  const [typeFilter, setTypeFilter] = useState<AlertType | "all">("all");
  const [reportTarget, setReportTarget] = useState<LiveAlert | DBAlert | null>(null);
 
  const audioCtxRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const alertIdRef = useRef(0);
 
  useEffect(() => {
    const t = setInterval(() => setClock(new Date().toLocaleString("en-IN")), 1000);
    return () => clearInterval(t);
  }, []);
 
  const loadData = useCallback(async () => {
    const [{ data: u }, { data: a }, { data: t }] = await Promise.all([
      supabase.from("profiles").select("*"),
      supabase.from("sos_alerts").select("*").order("created_at", { ascending: false }),
      supabase.from("trips").select("*").order("started_at", { ascending: false }),
    ]);
    setUsers(u || []);
    setDbAlerts(a || []);
    setTrips(t || []);
  }, []);
 
  useEffect(() => { void loadData(); }, [loadData]);
 
  useEffect(() => {
    const channel = supabase.channel("admin-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "sos_alerts" }, () => {
        supabase.from("sos_alerts").select("*").order("created_at", { ascending: false }).then(({ data }) => { if (data) setDbAlerts(data); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "trips" }, () => {
        supabase.from("trips").select("*").order("started_at", { ascending: false }).then(({ data }) => { if (data) setTrips(data); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, () => {
        supabase.from("profiles").select("*").then(({ data }) => { if (data) setUsers(data); });
      })
      .subscribe();
    return () => { void supabase.removeChannel(channel); };
  }, []);
 
  // CCTV simulation
  useEffect(() => {
    const interval = setInterval(() => {
      const possibleTypes: AlertType[] = ["motion", "crowd"];
      if (isAfterHours()) possibleTypes.push("after-hours");
      if (Math.random() < 0.3) {
        const type = pickRandom(possibleTypes);
        const severity = SEVERITY_FOR[type];
        const camIdx = randomBetween(0, 5);
        const message = pickRandom(ALERT_MESSAGES[type]);
        const t = nowStr();
        setFeeds((prev) => prev.map((f, i) => i === camIdx ? { ...f, alert: type, alertTime: t, alertCount: f.alertCount + 1 } : f));
        setLiveAlerts((prev) => [{
          id: ++alertIdRef.current,
          cameraId: camIdx,
          cameraLabel: INITIAL_FEEDS[camIdx].label,
          type, severity, message, time: t, reported: false
        }, ...prev].slice(0, 50));
        setGlobalAlarm(true);
        setAlarmDismissed(false);
      }
      setFeeds((prev) => prev.map((f) => f.alert && Math.random() < 0.2 ? { ...f, alert: null, alertTime: null } : f));
    }, 4000);
    return () => clearInterval(interval);
  }, []);
 
  // alarm sound
  useEffect(() => {
    if (globalAlarm && !alarmDismissed) {
      if (!audioCtxRef.current)
        audioCtxRef.current = new (window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext)();
      const ctx = audioCtxRef.current;
      let playing = true;
      const playBeep = () => {
        if (!playing) return;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain); gain.connect(ctx.destination);
        osc.frequency.setValueAtTime(880, ctx.currentTime);
        osc.frequency.setValueAtTime(660, ctx.currentTime + 0.15);
        gain.gain.setValueAtTime(0.28, ctx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
        osc.start(ctx.currentTime); osc.stop(ctx.currentTime + 0.35);
      };
      playBeep();
      alarmIntervalRef.current = setInterval(playBeep, 1200);
      return () => { playing = false; if (alarmIntervalRef.current) clearInterval(alarmIntervalRef.current); };
    } else {
      if (alarmIntervalRef.current) clearInterval(alarmIntervalRef.current);
    }
  }, [globalAlarm, alarmDismissed]);
 
  const dismissAlarm = () => {
    setAlarmDismissed(true); setGlobalAlarm(false);
    setFeeds((prev) => prev.map((f) => ({ ...f, alert: null, alertTime: null })));
  };
 
  const handleAcknowledge = async (id: string) => { await supabase.from("sos_alerts").update({ status: "acknowledged" }).eq("id", id); };
  const handleResolve = async (id: string) => { await supabase.from("sos_alerts").update({ status: "resolved" }).eq("id", id); };
 
  const markReported = (id: number) => {
    setLiveAlerts((prev) => prev.map((a) => a.id === id ? { ...a, reported: true } : a));
  };
 
  const activeAlerts = feeds.filter((f) => f.alert);
  const openSOS = dbAlerts.filter((a) => !a.status || a.status === "open").length;
  const activeTrips = trips.filter((t) => t.status === "active").length;
  const criticalCount = liveAlerts.filter((a) => a.severity === "critical").length;
  const mostActiveCamera = feeds.reduce((a, b) => a.alertCount > b.alertCount ? a : b);
 
  // Filtered live alerts
  const filteredLiveAlerts = liveAlerts.filter((a) => {
    if (severityFilter !== "all" && a.severity !== severityFilter) return false;
    if (typeFilter !== "all" && a.type !== typeFilter) return false;
    return true;
  });
 
  // Analytics data
  const alertsByCamera = feeds.map((f) => ({ label: f.label, count: f.alertCount })).sort((a, b) => b.count - a.count);
  const alertsByType = {
    motion: liveAlerts.filter((a) => a.type === "motion").length,
    crowd: liveAlerts.filter((a) => a.type === "crowd").length,
    "after-hours": liveAlerts.filter((a) => a.type === "after-hours").length,
  };
 
  const TAB_STYLE = (tab: typeof activeTab) => ({
    padding: "8px 18px", fontSize: 10, fontWeight: 700, letterSpacing: 2,
    border: "none", borderBottom: activeTab === tab ? "2px solid #38bdf8" : "2px solid transparent",
    background: "transparent", color: activeTab === tab ? "#38bdf8" : "#475569",
    cursor: "pointer", fontFamily: "'Courier New', monospace", textTransform: "uppercase" as const, transition: "color 0.2s",
  });
 
  const FILTER_BTN = (active: boolean, color?: string) => ({
    padding: "4px 12px", fontSize: 9, fontWeight: 700, letterSpacing: 1,
    border: `1px solid ${active ? (color || "#38bdf8") : "#1e2d3d"}`,
    background: active ? `${color || "#38bdf8"}18` : "transparent",
    color: active ? (color || "#38bdf8") : "#475569",
    cursor: "pointer", borderRadius: 4, fontFamily: "'Courier New', monospace",
    transition: "all 0.15s",
  });
 
  return (
    <div style={{ minHeight: "100vh", background: "#030712", color: "#e2e8f0", fontFamily: "'Courier New', monospace" }}>
 
      {/* ── TOP NAV ── */}
      <div style={{ background: "linear-gradient(90deg,#060c16,#0a1628)", borderBottom: "1px solid #1e2d3d", padding: "0 28px", display: "flex", alignItems: "center", justifyContent: "space-between", height: 54, position: "sticky", top: 0, zIndex: 200 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ width: 9, height: 9, borderRadius: "50%", background: activeAlerts.length > 0 ? "#ef4444" : "#22c55e", boxShadow: activeAlerts.length > 0 ? "0 0 12px #ef4444" : "0 0 8px #22c55e" }} />
          <span style={{ fontSize: 13, fontWeight: 900, letterSpacing: 4, color: "#f1f5f9", textTransform: "uppercase" }}>WanderSafe</span>
          <span style={{ fontSize: 9, color: "#1e3a5f", letterSpacing: 2, padding: "2px 8px", background: "#0c1a2e", border: "1px solid #1e3a5f", borderRadius: 3 }}>ADMIN CONSOLE</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <span style={{ fontSize: 10, color: "#334155" }}>{clock}</span>
          <span style={{ fontSize: 10, color: activeAlerts.length > 0 ? "#ef4444" : "#22c55e" }}>● {activeAlerts.length} CAM ALERT{activeAlerts.length !== 1 ? "S" : ""}</span>
          {criticalCount > 0 && <span style={{ fontSize: 10, color: "#ef4444", fontWeight: 700, animation: "pulse 0.8s infinite" }}>🔴 {criticalCount} CRITICAL</span>}
          <button onClick={() => navigate("/")} style={{ background: "#0f172a", color: "#94a3b8", border: "1px solid #1e2d3d", borderRadius: 5, padding: "5px 12px", fontSize: 9, letterSpacing: 1, cursor: "pointer", fontFamily: "'Courier New', monospace" }}>← BACK TO APP</button>
        </div>
      </div>
 
      {/* ── ALARM BANNER ── */}
      {globalAlarm && !alarmDismissed && (
        <div style={{ background: "repeating-linear-gradient(90deg,#7f1d1d 0px,#991b1b 40px,#7f1d1d 80px)", padding: "11px 28px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "2px solid #ef4444" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 22 }}>🚨</span>
            <span style={{ fontWeight: 900, fontSize: 12, letterSpacing: 2.5, color: "#fca5a5", textTransform: "uppercase" }}>SECURITY ALERT — SUSPICIOUS ACTIVITY DETECTED ON {activeAlerts.length} CAMERA{activeAlerts.length !== 1 ? "S" : ""}</span>
          </div>
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={() => { setReportTarget(liveAlerts[0] ?? null); }} style={{ background: "#7f1d1d", color: "#fca5a5", border: "1px solid #ef4444", borderRadius: 5, padding: "5px 16px", fontSize: 10, fontWeight: 700, cursor: "pointer", letterSpacing: 1, fontFamily: "'Courier New', monospace" }}>🚔 REPORT</button>
            <button onClick={dismissAlarm} style={{ background: "#1e293b", color: "#f87171", border: "1px solid #ef4444", borderRadius: 5, padding: "5px 16px", fontSize: 10, fontWeight: 700, cursor: "pointer", letterSpacing: 1, fontFamily: "'Courier New', monospace" }}>DISMISS ALL</button>
          </div>
        </div>
      )}
 
      {/* ── STATS ROW ── */}
      <div style={{ padding: "20px 28px 0", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
        <StatCard label="Cameras" value={feeds.length} />
        <StatCard label="Cam Alerts" value={activeAlerts.length} accent={activeAlerts.length > 0 ? "#ef4444" : "#22c55e"} />
        <StatCard label="Critical" value={criticalCount} accent={criticalCount > 0 ? "#ef4444" : "#94a3b8"} sub="live cam alerts" />
        <StatCard label="Active Trips" value={activeTrips} accent={activeTrips > 0 ? "#4ade80" : "#94a3b8"} />
        <StatCard label="Open SOS" value={openSOS} accent={openSOS > 0 ? "#f87171" : "#94a3b8"} />
        <StatCard label="Total Alerts" value={dbAlerts.length} accent="#f59e0b" />
      </div>
 
      {/* ── TABS ── */}
      <div style={{ padding: "18px 28px 0", borderBottom: "1px solid #1e2d3d", display: "flex", gap: 0, overflowX: "auto" }}>
        {(["cctv", "analytics", "sos", "trips", "users"] as const).map((tab) => (
          <button key={tab} style={TAB_STYLE(tab)} onClick={() => setActiveTab(tab)}>
            {tab === "cctv" ? "📹 CCTV" : tab === "analytics" ? "📊 Analytics" : tab === "sos" ? "🚨 SOS Alerts" : tab === "trips" ? "🗺 Trips" : "👤 Users"}
          </button>
        ))}
      </div>
 
      <div style={{ padding: "24px 28px", display: "flex", flexDirection: "column", gap: 24 }}>
 
        {/* ── CCTV TAB ── */}
        {activeTab === "cctv" && (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(290px, 1fr))", gap: 16 }}>
              {feeds.map((feed) => <CameraTile key={feed.id} feed={feed} />)}
            </div>
 
            {/* Filters */}
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span style={{ color: "#334155", fontSize: 9, letterSpacing: 2 }}>SEVERITY:</span>
              {(["all", "critical", "high", "medium", "low"] as const).map((s) => (
                <button key={s} style={FILTER_BTN(severityFilter === s, s !== "all" ? SEVERITY_COLOR[s as Severity] : undefined)} onClick={() => setSeverityFilter(s)}>
                  {s.toUpperCase()}
                </button>
              ))}
              <span style={{ color: "#334155", fontSize: 9, letterSpacing: 2, marginLeft: 12 }}>TYPE:</span>
              {(["all", "motion", "crowd", "after-hours"] as const).map((t) => (
                <button key={t} style={FILTER_BTN(typeFilter === t, t !== "all" ? ALERT_COLORS[t as AlertType] : undefined)} onClick={() => setTypeFilter(t)}>
                  {t.toUpperCase()}
                </button>
              ))}
            </div>
 
            {/* Live Alert Log */}
            <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
              <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
                  <span style={{ color: "#f87171", fontSize: 10, fontWeight: 700, letterSpacing: 2 }}>▶ LIVE ALERT LOG</span>
                  <span style={{ background: "#1a0505", color: "#f87171", border: "1px solid #7f1d1d", borderRadius: 3, fontSize: 9, padding: "1px 7px", fontWeight: 700 }}>{filteredLiveAlerts.length}</span>
                </div>
                <span style={{ color: "#334155", fontSize: 9 }}>showing {filteredLiveAlerts.length} of {liveAlerts.length}</span>
              </div>
              <div style={{ maxHeight: 380, overflowY: "auto", padding: "10px 14px", display: "flex", flexDirection: "column", gap: 5 }}>
                {filteredLiveAlerts.length === 0 ? (
                  <p style={{ color: "#1e3a5f", fontSize: 11, textAlign: "center", padding: "20px 0" }}>● No alerts match current filters</p>
                ) : filteredLiveAlerts.map((a) => (
                  <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 8, background: a.reported ? "#060c16" : SEVERITY_BG[a.severity], border: `1px solid ${SEVERITY_COLOR[a.severity]}22`, borderLeft: `3px solid ${SEVERITY_COLOR[a.severity]}`, borderRadius: 6, padding: "8px 12px", fontSize: 10, opacity: a.reported ? 0.5 : 1 }}>
                    <span style={{ fontSize: 13 }}>{ALERT_ICONS[a.type]}</span>
                    <SeverityBadge severity={a.severity} />
                    <span style={{ color: ALERT_COLORS[a.type], fontWeight: 700, minWidth: 70, letterSpacing: 1 }}>{a.type.toUpperCase()}</span>
                    <span style={{ color: "#64748b" }}>CAM {String(a.cameraId + 1).padStart(2, "0")} — {a.cameraLabel}</span>
                    <span style={{ color: "#94a3b8", flex: 1 }}>{a.message}</span>
                    <span style={{ color: "#334155", whiteSpace: "nowrap", fontSize: 9 }}>{a.time}</span>
                    {!a.reported ? (
                      <button onClick={() => { setReportTarget(a); markReported(a.id); }} style={{ background: "#7f1d1d", color: "#fca5a5", border: "1px solid #ef444444", borderRadius: 4, padding: "3px 10px", fontSize: 8, fontWeight: 700, cursor: "pointer", whiteSpace: "nowrap", fontFamily: "'Courier New', monospace" }}>🚔 REPORT</button>
                    ) : (
                      <span style={{ color: "#334155", fontSize: 8, whiteSpace: "nowrap" }}>REPORTED</span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
 
        {/* ── ANALYTICS TAB ── */}
        {activeTab === "analytics" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
 
            {/* Summary cards */}
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(160px, 1fr))", gap: 12 }}>
              <StatCard label="Most active camera" value={mostActiveCamera.label} accent="#f59e0b" sub={`${mostActiveCamera.alertCount} alerts`} />
              <StatCard label="Motion alerts" value={alertsByType.motion} accent="#f59e0b" />
              <StatCard label="Crowd alerts" value={alertsByType.crowd} accent="#ef4444" />
              <StatCard label="After-hours" value={alertsByType["after-hours"]} accent="#8b5cf6" />
            </div>
 
            {/* Per-camera alert bar chart */}
            <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, padding: 20 }}>
              <p style={{ color: "#475569", fontSize: 9, letterSpacing: 2, margin: "0 0 16px" }}>ALERT COUNT PER CAMERA</p>
              <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
                {alertsByCamera.map((cam) => {
                  const maxCount = Math.max(...alertsByCamera.map((c) => c.count), 1);
                  const pct = (cam.count / maxCount) * 100;
                  return (
                    <div key={cam.label} style={{ display: "flex", alignItems: "center", gap: 12 }}>
                      <span style={{ color: "#475569", fontSize: 10, minWidth: 110 }}>{cam.label}</span>
                      <div style={{ flex: 1, background: "#0a0e14", borderRadius: 3, height: 16, overflow: "hidden" }}>
                        <div style={{ width: `${pct}%`, height: "100%", background: pct > 70 ? "#ef4444" : pct > 40 ? "#f59e0b" : "#38bdf8", borderRadius: 3, transition: "width 0.5s", display: "flex", alignItems: "center", paddingLeft: 6 }}>
                          {pct > 15 && <span style={{ fontSize: 8, color: "rgba(0,0,0,0.7)", fontWeight: 700 }}>{cam.count}</span>}
                        </div>
                      </div>
                      <span style={{ color: "#334155", fontSize: 10, minWidth: 24, textAlign: "right" }}>{cam.count}</span>
                    </div>
                  );
                })}
              </div>
            </div>
 
            {/* Severity breakdown */}
            <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, padding: 20 }}>
              <p style={{ color: "#475569", fontSize: 9, letterSpacing: 2, margin: "0 0 16px" }}>SEVERITY BREAKDOWN (LIVE SESSION)</p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 12 }}>
                {(["critical", "high", "medium", "low"] as Severity[]).map((sev) => {
                  const count = liveAlerts.filter((a) => a.severity === sev).length;
                  return (
                    <div key={sev} style={{ background: SEVERITY_BG[sev], border: `1px solid ${SEVERITY_COLOR[sev]}33`, borderRadius: 8, padding: "14px 16px", textAlign: "center" }}>
                      <p style={{ color: SEVERITY_COLOR[sev], fontSize: 22, fontWeight: 800, margin: 0 }}>{count}</p>
                      <p style={{ color: SEVERITY_COLOR[sev], fontSize: 9, letterSpacing: 2, margin: "4px 0 0", textTransform: "uppercase" }}>{sev}</p>
                    </div>
                  );
                })}
              </div>
            </div>
 
            {/* Camera uptime */}
            <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, padding: 20 }}>
              <p style={{ color: "#475569", fontSize: 9, letterSpacing: 2, margin: "0 0 16px" }}>CAMERA STATUS</p>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: 10 }}>
                {feeds.map((f) => (
                  <div key={f.id} style={{ background: "#060c16", border: `1px solid ${f.alert ? "#ef444444" : "#1e2d3d"}`, borderRadius: 8, padding: "10px 14px", display: "flex", flexDirection: "column", gap: 4 }}>
                    <span style={{ color: "#7dd3fc", fontSize: 9, fontWeight: 700 }}>CAM {String(f.id + 1).padStart(2, "0")}</span>
                    <span style={{ color: "#475569", fontSize: 9 }}>{f.label}</span>
                    <div style={{ display: "flex", alignItems: "center", gap: 5 }}>
                      <div style={{ width: 6, height: 6, borderRadius: "50%", background: f.alert ? "#ef4444" : "#22c55e" }} />
                      <span style={{ color: f.alert ? "#ef4444" : "#22c55e", fontSize: 8, fontWeight: 700 }}>{f.alert ? "ALERT" : "CLEAR"}</span>
                    </div>
                    <span style={{ color: "#334155", fontSize: 8 }}>{f.alertCount} total alerts</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
 
        {/* ── SOS TAB ── */}
        {activeTab === "sos" && (
          <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ color: "#f87171", fontSize: 10, fontWeight: 700, letterSpacing: 2 }}>▶ SOS ALERTS — LIVE FROM DATABASE</span>
              <span style={{ color: "#475569", fontSize: 9 }}>{dbAlerts.length} TOTAL · {openSOS} OPEN</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
              {dbAlerts.length === 0 ? (
                <p style={{ color: "#1e3a5f", fontSize: 11, textAlign: "center", padding: "30px 0" }}>No SOS alerts found.</p>
              ) : dbAlerts.map((a, i) => (
                <div key={a.id} style={{ display: "grid", gridTemplateColumns: "1fr 2fr 1fr auto", alignItems: "center", gap: 12, padding: "12px 18px", borderBottom: i < dbAlerts.length - 1 ? "1px solid #0f172a" : "none", fontSize: 11, background: a.status === "open" || !a.status ? SEVERITY_BG["critical"] : "transparent" }}>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span style={{ color: "#334155", fontSize: 9 }}>{a.user_id.slice(0, 10)}...</span>
                    <span style={{ color: "#475569", fontSize: 8 }}>{new Date(a.created_at).toLocaleString("en-IN")}</span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 3 }}>
                    <span style={{ color: a.status === "open" || !a.status ? "#f87171" : "#64748b", fontWeight: a.status === "open" || !a.status ? 700 : 400 }}>{a.message}</span>
                    {a.latitude && <a href={`https://www.google.com/maps?q=${a.latitude},${a.longitude}`} target="_blank" rel="noopener noreferrer" style={{ color: "#38bdf8", fontSize: 9 }}>📍 View on Maps</a>}
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 4, alignItems: "flex-start" }}>
                    <SeverityBadge severity="critical" />
                    <span style={{ background: a.status === "resolved" ? "#14532d" : a.status === "acknowledged" ? "#1e3a5f" : "#7f1d1d", color: a.status === "resolved" ? "#4ade80" : a.status === "acknowledged" ? "#38bdf8" : "#fca5a5", fontSize: 8, padding: "2px 8px", borderRadius: 3, fontWeight: 700 }}>
                      {(a.status || "open").toUpperCase()}
                    </span>
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                    {(!a.status || a.status === "open") && (
                      <button onClick={() => handleAcknowledge(a.id)} style={{ background: "#0c1a2e", color: "#38bdf8", border: "1px solid #1e3a5f", borderRadius: 3, padding: "3px 10px", fontSize: 8, cursor: "pointer", fontFamily: "'Courier New', monospace", fontWeight: 700 }}>ACK</button>
                    )}
                    {a.status !== "resolved" && (
                      <button onClick={() => handleResolve(a.id)} style={{ background: "#0a1f0f", color: "#4ade80", border: "1px solid #14532d", borderRadius: 3, padding: "3px 10px", fontSize: 8, cursor: "pointer", fontFamily: "'Courier New', monospace", fontWeight: 700 }}>RESOLVE</button>
                    )}
                    <button onClick={() => setReportTarget(a)} style={{ background: "#7f1d1d", color: "#fca5a5", border: "1px solid #ef444444", borderRadius: 3, padding: "3px 10px", fontSize: 8, cursor: "pointer", fontFamily: "'Courier New', monospace", fontWeight: 700 }}>🚔 REPORT</button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
 
        {/* ── TRIPS TAB ── */}
        {activeTab === "trips" && (
          <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "#38bdf8", fontSize: 10, fontWeight: 700, letterSpacing: 2 }}>▶ ALL TRIPS</span>
              <div style={{ display: "flex", gap: 10, fontSize: 9 }}>
                <span style={{ color: "#4ade80" }}>● {activeTrips} ACTIVE</span>
                <span style={{ color: "#475569" }}>{trips.length} TOTAL</span>
              </div>
            </div>
            <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 11 }}>
              <thead>
                <tr style={{ background: "#060c16" }}>
                  {["User ID", "Trip Title", "Status", "Started At"].map((h) => (
                    <th key={h} style={{ padding: "10px 18px", color: "#334155", fontSize: 9, fontWeight: 700, letterSpacing: 2, textAlign: "left", borderBottom: "1px solid #1e2d3d" }}>{h.toUpperCase()}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {trips.length === 0 ? (
                  <tr><td colSpan={4} style={{ padding: "24px 18px", color: "#1e3a5f", textAlign: "center" }}>No trips found.</td></tr>
                ) : trips.map((t, i) => (
                  <tr key={t.id} style={{ borderBottom: i < trips.length - 1 ? "1px solid #0f172a" : "none", background: t.status === "active" ? "rgba(20,83,45,0.1)" : "transparent" }}>
                    <td style={{ padding: "10px 18px", color: "#334155", fontSize: 9 }}>{t.user_id.slice(0, 10)}...</td>
                    <td style={{ padding: "10px 18px", color: "#cbd5e1" }}>{t.title}</td>
                    <td style={{ padding: "10px 18px" }}>
                      <span style={{ background: t.status === "active" ? "#14532d" : "#1e293b", color: t.status === "active" ? "#4ade80" : "#475569", borderRadius: 4, padding: "3px 10px", fontSize: 9, fontWeight: 700 }}>{t.status.toUpperCase()}</span>
                    </td>
                    <td style={{ padding: "10px 18px", color: "#475569", fontSize: 9 }}>{new Date(t.started_at).toLocaleString("en-IN")}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
 
        {/* ── USERS TAB ── */}
        {activeTab === "users" && (
          <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", justifyContent: "space-between" }}>
              <span style={{ color: "#38bdf8", fontSize: 10, fontWeight: 700, letterSpacing: 2 }}>▶ REGISTERED USERS</span>
              <span style={{ color: "#475569", fontSize: 9 }}>{users.length} TOTAL</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column" }}>
              {users.length === 0 ? (
                <p style={{ color: "#1e3a5f", fontSize: 11, textAlign: "center", padding: "30px 0" }}>No users found.</p>
              ) : users.map((u, i) => (
                <div key={u.id} style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "13px 18px", borderBottom: i < users.length - 1 ? "1px solid #0f172a" : "none", fontSize: 11 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                    <div style={{ width: 32, height: 32, borderRadius: "50%", background: `hsl(${(u.id.charCodeAt(0) * 37) % 360},50%,25%)`, border: "1px solid #1e2d3d", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 13, fontWeight: 700, color: "#94a3b8" }}>
                      {(u.full_name || "?")[0]?.toUpperCase()}
                    </div>
                    <span style={{ color: "#cbd5e1", fontWeight: 600 }}>{u.full_name || "Unnamed User"}</span>
                  </div>
                  <span style={{ color: "#334155", fontSize: 9 }}>{u.id.slice(0, 16)}...</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
 
      {/* ── REPORT MODAL ── */}
      {reportTarget && <ReportModal alert={reportTarget} onClose={() => setReportTarget(null)} />}
 
      <style>{`
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.2} }
        @keyframes alarmSlide { 0%{background-position:0 0} 100%{background-position:80px 0} }
        ::-webkit-scrollbar { width: 4px; } ::-webkit-scrollbar-track { background: #0a0e14; } ::-webkit-scrollbar-thumb { background: #1e2d3d; border-radius: 2px; }
      `}</style>
    </div>
  );
}