import { useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import AuthPanel from "@/components/wandersafe/AuthPanel";
import WanderSafeDashboard from "@/components/wandersafe/WanderSafeDashboard";
import { supabase } from "@/integrations/supabase/client";
import { useNavigate } from "react-router-dom";

const Index = () => {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, nextSession) => {
      setSession(nextSession);
    });

    supabase.auth.getSession().then(({ data: sessionData }) => {
      setSession(sessionData.session);
      setLoading(false);
    });

    return () => {
      data.subscription.unsubscribe();
    };
  }, []);

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4 py-10">
        <p className="text-muted-foreground">Loading WanderSafe...</p>
      </div>
    );
  }

  if (!session) {
    return <AuthPanel />;
  }

  return (
    <div className="relative">
      {/* Discreet Admin Button */}
      <button
        onClick={() => navigate("/admin")}
        className="fixed bottom-4 right-4 z-50 bg-gray-800 text-white text-xs px-3 py-1.5 rounded-full shadow-lg opacity-50 hover:opacity-100 transition-opacity"
      >
        Admin
      </button>
      <WanderSafeDashboard session={session} />
    </div>
  );
};

export default Index;