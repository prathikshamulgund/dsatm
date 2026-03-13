import { FormEvent, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { supabase } from "@/integrations/supabase/client";
import { toast } from "sonner";

type Mode = "signin" | "signup";

const AuthPanel = () => {
  const [mode, setMode] = useState<Mode>("signin");
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);

  const title = useMemo(() => (mode === "signin" ? "Welcome back" : "Create your account"), [mode]);

  const handleAuth = async (event: FormEvent) => {
    event.preventDefault();
    setIsSubmitting(true);

    try {
      if (mode === "signup") {
        const { data, error } = await supabase.auth.signUp({
          email,
          password,
          options: {
            emailRedirectTo: window.location.origin,
            data: {
              full_name: fullName,
            },
          },
        });

        if (error) throw error;

        if (data.user?.id && fullName.trim()) {
          await supabase
            .from("profiles")
            .upsert({ id: data.user.id, full_name: fullName.trim() }, { onConflict: "id" });
        }

        toast.success("Account created. Please check your email if confirmation is required.");
      } else {
        const { error } = await supabase.auth.signInWithPassword({ email, password });
        if (error) throw error;
        toast.success("Signed in successfully.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Authentication failed.");
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <main className="flex min-h-screen items-center justify-center px-4 py-10">
      <Card className="w-full max-w-md rounded-2xl border-border/80 bg-card/95 shadow-glow backdrop-blur">
        <CardHeader className="space-y-4">
          <p className="text-sm font-medium uppercase tracking-[0.25em] text-muted-foreground">WanderSafe</p>
          <div>
            <h1 className="font-display text-3xl font-bold">{title}</h1>
            <CardDescription>Secure journeys with live tracking, SOS alerts, and trusted contact sharing.</CardDescription>
          </div>

          <div className="grid grid-cols-2 gap-2 rounded-lg bg-secondary/70 p-1">
            <Button type="button" variant={mode === "signin" ? "hero" : "ghost"} onClick={() => setMode("signin")}>
              Sign in
            </Button>
            <Button type="button" variant={mode === "signup" ? "hero" : "ghost"} onClick={() => setMode("signup")}>
              Sign up
            </Button>
          </div>
        </CardHeader>

        <CardContent>
          <form className="space-y-4" onSubmit={handleAuth}>
            {mode === "signup" && (
              <div className="space-y-2">
                <Label htmlFor="fullName">Full name</Label>
                <Input
                  id="fullName"
                  value={fullName}
                  onChange={(event) => setFullName(event.target.value)}
                  required
                  placeholder="Alex Morgan"
                />
              </div>
            )}

            <div className="space-y-2">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
                type="email"
                placeholder="alex@example.com"
              />
            </div>

            <div className="space-y-2">
              <Label htmlFor="password">Password</Label>
              <Input
                id="password"
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                required
                type="password"
                minLength={6}
                placeholder="At least 6 characters"
              />
            </div>

            <Button type="submit" variant="hero" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? "Please wait..." : mode === "signin" ? "Sign in" : "Create account"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </main>
  );
};

export default AuthPanel;
