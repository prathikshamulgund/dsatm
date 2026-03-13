import { useEffect, useState, useRef, useCallback } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";

// ── types ──────────────────────────────────────────────────────────────────
interface CCTVFeed {
  id: number;
  label: string;
  location: string;
  alert: AlertType | null;
  alertTime: string | null;
}
type AlertType = "motion" | "crowd" | "after-hours";
interface LiveAlert {
  id: number;
  cameraId: number;
  cameraLabel: string;
  type: AlertType;
  message: string;
  time: string;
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
const INITIAL_FEEDS: CCTVFeed[] = [
  { id: 0, label: "Main Entrance", location: "Block A", alert: null, alertTime: null },
  { id: 1, label: "Lobby", location: "Ground Floor", alert: null, alertTime: null },
  { id: 2, label: "Parking Lot", location: "Basement", alert: null, alertTime: null },
  { id: 3, label: "Corridor 1", location: "Floor 2", alert: null, alertTime: null },
  { id: 4, label: "Server Room", location: "Floor 3", alert: null, alertTime: null },
  { id: 5, label: "Rear Exit", location: "Block B", alert: null, alertTime: null },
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
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, W, H);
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
    <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: feed.alert ? "2px solid #ef4444" : "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden", boxShadow: feed.alert ? "0 0 24px rgba(239,68,68,0.35), 0 4px 16px rgba(0,0,0,0.6)" : "0 4px 16px rgba(0,0,0,0.5)", transition: "all 0.3s", fontFamily: "'Courier New', monospace" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "7px 12px", background: "rgba(6,10,16,0.9)", borderBottom: "1px solid #1e2d3d" }}>
        <span style={{ color: "#7dd3fc", fontSize: 10, fontWeight: 700, letterSpacing: 1.5 }}>CAM {String(feed.id + 1).padStart(2, "0")} — {feed.label}</span>
        <span style={{ color: "#334155", fontSize: 9, background: "#0f172a", padding: "1px 6px", borderRadius: 3 }}>{feed.location}</span>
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
function StatCard({ label, value, accent }: { label: string; value: string | number; accent?: string }) {
  return (
    <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, padding: "14px 18px", display: "flex", flexDirection: "column", gap: 4 }}>
      <span style={{ color: "#475569", fontSize: 9, letterSpacing: 2, textTransform: "uppercase", fontFamily: "'Courier New', monospace" }}>{label}</span>
      <span style={{ color: accent || "#f1f5f9", fontSize: 22, fontWeight: 800, fontFamily: "'Courier New', monospace" }}>{value}</span>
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
  const [activeTab, setActiveTab] = useState<"cctv" | "users" | "trips" | "sos">("cctv");
  const [clock, setClock] = useState(new Date().toLocaleString("en-IN"));
  const audioCtxRef = useRef<AudioContext | null>(null);
  const alarmIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const alertIdRef = useRef(0);

  // clock tick
  useEffect(() => {
    const t = setInterval(() => setClock(new Date().toLocaleString("en-IN")), 1000);
    return () => clearInterval(t);
  }, []);

  // load supabase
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

  // realtime supabase subscriptions
  useEffect(() => {
    const channel = supabase.channel("admin-realtime")
      .on("postgres_changes", { event: "*", schema: "public", table: "sos_alerts" }, () => {
        supabase.from("sos_alerts").select("*").order("created_at", { ascending: false })
          .then(({ data }) => { if (data) setDbAlerts(data); });
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "trips" }, () => {
        supabase.from("trips").select("*").order("started_at", { ascending: false })
          .then(({ data }) => { if (data) setTrips(data); });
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
        const camIdx = randomBetween(0, 5);
        const message = pickRandom(ALERT_MESSAGES[type]);
        const t = nowStr();
        setFeeds((prev) => prev.map((f, i) => i === camIdx ? { ...f, alert: type, alertTime: t } : f));
        setLiveAlerts((prev) => [{ id: ++alertIdRef.current, cameraId: camIdx, cameraLabel: INITIAL_FEEDS[camIdx].label, type, message, time: t }, ...prev].slice(0, 30));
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
        audioCtxRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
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

  const handleAcknowledge = async (id: string) => {
    await supabase.from("sos_alerts").update({ status: "acknowledged" }).eq("id", id);
  };
  const handleResolve = async (id: string) => {
    await supabase.from("sos_alerts").update({ status: "resolved" }).eq("id", id);
  };

  const activeAlerts = feeds.filter((f) => f.alert);
  const openSOS = dbAlerts.filter((a) => !a.status || a.status === "open").length;
  const activeTrips = trips.filter((t) => t.status === "active").length;

  const TAB_STYLE = (tab: typeof activeTab) => ({
    padding: "8px 18px",
    fontSize: 10,
    fontWeight: 700,
    letterSpacing: 2,
    border: "none",
    borderBottom: activeTab === tab ? "2px solid #38bdf8" : "2px solid transparent",
    background: "transparent",
    color: activeTab === tab ? "#38bdf8" : "#475569",
    cursor: "pointer",
    fontFamily: "'Courier New', monospace",
    textTransform: "uppercase" as const,
    transition: "color 0.2s",
  });

  return (
    <div style={{ minHeight: "100vh", background: "#030712", color: "#e2e8f0", fontFamily: "'Courier New', monospace" }}>

      {/* ── TOP NAV ── */}
      <div style={{ background: "linear-gradient(90deg,#060c16,#0a1628)", borderBottom: "1px solid #1e2d3d", padding: "0 28px", display: "flex", alignItems: "center", justifyContent: "space-between", height: 54, position: "sticky", top: 0, zIndex: 200, backdropFilter: "blur(10px)" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 14 }}>
          <div style={{ width: 9, height: 9, borderRadius: "50%", background: activeAlerts.length > 0 ? "#ef4444" : "#22c55e", boxShadow: activeAlerts.length > 0 ? "0 0 12px #ef4444" : "0 0 8px #22c55e", animation: activeAlerts.length > 0 ? "pulse 0.8s infinite" : "none" }} />
          <span style={{ fontSize: 13, fontWeight: 900, letterSpacing: 4, color: "#f1f5f9", textTransform: "uppercase" }}>WanderSafe</span>
          <span style={{ fontSize: 9, color: "#1e3a5f", letterSpacing: 2, padding: "2px 8px", background: "#0c1a2e", border: "1px solid #1e3a5f", borderRadius: 3 }}>ADMIN CONSOLE</span>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <span style={{ fontSize: 10, color: "#334155" }}>{clock}</span>
          <span style={{ fontSize: 10, color: activeAlerts.length > 0 ? "#ef4444" : "#22c55e" }}>● {activeAlerts.length} CAM ALERT{activeAlerts.length !== 1 ? "S" : ""}</span>
          <button onClick={() => navigate("/")} style={{ background: "#0f172a", color: "#94a3b8", border: "1px solid #1e2d3d", borderRadius: 5, padding: "5px 12px", fontSize: 9, letterSpacing: 1, cursor: "pointer", fontFamily: "'Courier New', monospace" }}>← BACK TO APP</button>
        </div>
      </div>

      {/* ── ALARM BANNER ── */}
      {globalAlarm && !alarmDismissed && (
        <div style={{ background: "repeating-linear-gradient(90deg,#7f1d1d 0px,#991b1b 40px,#7f1d1d 80px)", backgroundSize: "80px 100%", padding: "11px 28px", display: "flex", alignItems: "center", justifyContent: "space-between", borderBottom: "2px solid #ef4444", animation: "alarmSlide 1.5s linear infinite" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <span style={{ fontSize: 22 }}>🚨</span>
            <span style={{ fontWeight: 900, fontSize: 12, letterSpacing: 2.5, color: "#fca5a5", textTransform: "uppercase" }}>SECURITY ALERT — SUSPICIOUS ACTIVITY DETECTED ON {activeAlerts.length} CAMERA{activeAlerts.length !== 1 ? "S" : ""}</span>
          </div>
          <button onClick={dismissAlarm} style={{ background: "#1e293b", color: "#f87171", border: "1px solid #ef4444", borderRadius: 5, padding: "5px 16px", fontSize: 10, fontWeight: 700, cursor: "pointer", letterSpacing: 1, fontFamily: "'Courier New', monospace" }}>DISMISS ALL</button>
        </div>
      )}

      {/* ── STATS ROW ── */}
      <div style={{ padding: "20px 28px 0", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 12 }}>
        <StatCard label="Cameras" value={feeds.length} />
        <StatCard label="Cam Alerts" value={activeAlerts.length} accent={activeAlerts.length > 0 ? "#ef4444" : "#22c55e"} />
        <StatCard label="Registered Users" value={users.length} accent="#38bdf8" />
        <StatCard label="Active Trips" value={activeTrips} accent={activeTrips > 0 ? "#4ade80" : "#94a3b8"} />
        <StatCard label="Open SOS" value={openSOS} accent={openSOS > 0 ? "#f87171" : "#94a3b8"} />
        <StatCard label="Total Alerts" value={dbAlerts.length} accent="#f59e0b" />
      </div>

      {/* ── TABS ── */}
      <div style={{ padding: "18px 28px 0", borderBottom: "1px solid #1e2d3d", display: "flex", gap: 0 }}>
        {(["cctv", "sos", "trips", "users"] as const).map((tab) => (
          <button key={tab} style={TAB_STYLE(tab)} onClick={() => setActiveTab(tab)}>
            {tab === "cctv" ? "📹 CCTV" : tab === "sos" ? "🚨 SOS Alerts" : tab === "trips" ? "🗺 Trips" : "👤 Users"}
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

            {/* Live Alert Log */}
            <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
              <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", alignItems: "center", gap: 10 }}>
                <span style={{ color: "#f87171", fontSize: 10, fontWeight: 700, letterSpacing: 2 }}>▶ LIVE ALERT LOG</span>
                <span style={{ background: "#1a0505", color: "#f87171", border: "1px solid #7f1d1d", borderRadius: 3, fontSize: 9, padding: "1px 7px", fontWeight: 700 }}>{liveAlerts.length}</span>
              </div>
              <div style={{ maxHeight: 300, overflowY: "auto", padding: "10px 14px", display: "flex", flexDirection: "column", gap: 5 }}>
                {liveAlerts.length === 0 ? (
                  <p style={{ color: "#1e3a5f", fontSize: 11, textAlign: "center", padding: "20px 0" }}>● Monitoring... No alerts yet</p>
                ) : liveAlerts.map((a) => (
                  <div key={a.id} style={{ display: "flex", alignItems: "center", gap: 10, background: "#060c16", border: `1px solid ${ALERT_COLORS[a.type]}22`, borderLeft: `3px solid ${ALERT_COLORS[a.type]}`, borderRadius: 6, padding: "7px 12px", fontSize: 10 }}>
                    <span style={{ fontSize: 13 }}>{ALERT_ICONS[a.type]}</span>
                    <span style={{ color: ALERT_COLORS[a.type], fontWeight: 700, minWidth: 80, letterSpacing: 1 }}>{a.type.toUpperCase()}</span>
                    <span style={{ color: "#64748b" }}>CAM {String(a.cameraId + 1).padStart(2, "0")} — {a.cameraLabel}</span>
                    <span style={{ color: "#94a3b8", flex: 1 }}>{a.message}</span>
                    <span style={{ color: "#334155", whiteSpace: "nowrap" }}>{a.time}</span>
                  </div>
                ))}
              </div>
            </div>
          </>
        )}

        {/* ── SOS TAB ── */}
        {activeTab === "sos" && (
          <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span style={{ color: "#f87171", fontSize: 10, fontWeight: 700, letterSpacing: 2 }}>▶ SOS ALERTS — LIVE FROM DATABASE</span>
              <span style={{ color: "#475569", fontSize: 9 }}>{dbAlerts.length} TOTAL</span>
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 0 }}>
              {dbAlerts.length === 0 ? (
                <p style={{ color: "#1e3a5f", fontSize: 11, textAlign: "center", padding: "30px 0" }}>No SOS alerts found.</p>
              ) : dbAlerts.map((a, i) => (
                <div key={a.id} style={{ display: "grid", gridTemplateColumns: "1fr 2fr 1fr 1fr 1fr auto", alignItems: "center", gap: 12, padding: "12px 18px", borderBottom: i < dbAlerts.length - 1 ? "1px solid #0f172a" : "none", fontSize: 11, background: a.status === "open" || !a.status ? "rgba(127,29,29,0.06)" : "transparent", transition: "background 0.2s" }}>
                  <span style={{ color: "#334155", fontSize: 9, wordBreak: "break-all" }}>{a.user_id.slice(0, 8)}...</span>
                  <span style={{ color: a.status === "open" || !a.status ? "#f87171" : "#64748b", fontWeight: a.status === "open" || !a.status ? 700 : 400 }}>{a.message}</span>
                  <span style={{ color: "#475569", fontSize: 10 }}>{a.latitude?.toFixed(4)}</span>
                  <span style={{ color: "#475569", fontSize: 10 }}>{a.longitude?.toFixed(4)}</span>
                  <span style={{ color: "#334155", fontSize: 9 }}>{new Date(a.created_at).toLocaleString("en-IN")}</span>
                  <div style={{ display: "flex", gap: 6 }}>
                    <span style={{ background: a.status === "resolved" ? "#14532d" : a.status === "acknowledged" ? "#1e3a5f" : "#7f1d1d", color: a.status === "resolved" ? "#4ade80" : a.status === "acknowledged" ? "#38bdf8" : "#fca5a5", fontSize: 8, padding: "2px 8px", borderRadius: 3, fontWeight: 700, letterSpacing: 1 }}>
                      {(a.status || "open").toUpperCase()}
                    </span>
                    {(!a.status || a.status === "open") && (
                      <button onClick={() => handleAcknowledge(a.id)} style={{ background: "#0c1a2e", color: "#38bdf8", border: "1px solid #1e3a5f", borderRadius: 3, padding: "2px 8px", fontSize: 8, cursor: "pointer", fontFamily: "'Courier New', monospace", fontWeight: 700 }}>ACK</button>
                    )}
                    {a.status !== "resolved" && (
                      <button onClick={() => handleResolve(a.id)} style={{ background: "#0a1f0f", color: "#4ade80", border: "1px solid #14532d", borderRadius: 3, padding: "2px 8px", fontSize: 8, cursor: "pointer", fontFamily: "'Courier New', monospace", fontWeight: 700 }}>RESOLVE</button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* ── TRIPS TAB ── */}
        {activeTab === "trips" && (
          <div style={{ background: "linear-gradient(135deg,#0d1117,#0a0e14)", border: "1px solid #1e2d3d", borderRadius: 10, overflow: "hidden" }}>
            <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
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
                      <span style={{ background: t.status === "active" ? "#14532d" : "#1e293b", color: t.status === "active" ? "#4ade80" : "#475569", borderRadius: 4, padding: "3px 10px", fontSize: 9, fontWeight: 700, letterSpacing: 1 }}>{t.status.toUpperCase()}</span>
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
            <div style={{ padding: "12px 18px", borderBottom: "1px solid #1e2d3d", display: "flex", alignItems: "center", justifyContent: "space-between" }}>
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

      <style>{`
        @keyframes pulse { 0%,100%{opacity:1} 50%{opacity:0.2} }
        @keyframes alarmSlide { 0%{background-position:0 0} 100%{background-position:80px 0} }
        ::-webkit-scrollbar { width: 4px; } ::-webkit-scrollbar-track { background: #0a0e14; } ::-webkit-scrollbar-thumb { background: #1e2d3d; border-radius: 2px; }
      `}</style>
    </div>
  );
}