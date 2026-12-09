"use client";

import { FormEvent, useEffect, useState } from "react";
import { AudioLines, ShieldCheck } from "lucide-react";
import { authClient, getAuthSession } from "@/lib/auth-client";

type AuthUser = { id: string; name?: string | null; email?: string | null };

const googleOAuthEnabled = process.env.NEXT_PUBLIC_GOOGLE_OAUTH_ENABLED !== "false";

export function AuthGate({ children }: { children: (user: AuthUser) => React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let alive = true;
    getAuthSession().then(({ user }) => {
      if (alive) setUser(user);
    }).catch(() => {
      if (alive) setError("Could not reach the sign-in service. Please retry.");
    }).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      const result: any = mode === "signup"
        ? await authClient.signUp.email({ name: name.trim(), email: email.trim(), password, callbackURL: window.location.origin })
        : await authClient.signIn.email({ email: email.trim(), password });
      if (result?.error) throw new Error(result.error.message || (mode === "signup" ? "Account creation failed" : "Authentication failed"));
      const session = await getAuthSession();
      if (!session.user) {
        if (mode === "signup") {
          setMode("signin");
          setPassword("");
          setNotice("Account created. Check your email to verify your address, then sign in.");
          return;
        }
        throw new Error("Sign-in completed, but the session could not be restored. Please retry.");
      }
      setUser(session.user);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function signInWithGoogle() {
    setSubmitting(true);
    setError("");
    try {
      // Neon Managed Auth exposes Better Auth's /sign-in/social endpoint.
      // The SDK's social helper currently targets /sign-in/social/apply on this
      // proxy and receives 404, so start the standard redirect flow directly.
      const response = await fetch("/api/auth/sign-in/social", {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          provider: "google",
          callbackURL: window.location.origin,
        }),
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result?.url) {
        throw new Error(result?.message || result?.error || "Google sign-in could not be started");
      }
      window.location.assign(result.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Google sign-in failed");
      setSubmitting(false);
    }
  }

  if (user) return <>{children(user)}</>;
  if (loading) return <main className="auth-shell"><div className="auth-card"><div className="auth-logo"><AudioLines size={20}/></div><p>Connecting to Mantu securely…</p></div></main>;

  return <main className="auth-shell">
    <div className="auth-glow"/>
    <section className="auth-card">
      <div className="auth-logo"><AudioLines size={21}/></div>
      <div className="auth-eyebrow"><ShieldCheck size={12}/> PRIVATE PERSONAL WORKSPACE</div>
      <h1>{mode === "signin" ? "Welcome back." : "Create your workspace."}</h1>
      <p className="auth-subtitle">Sign in to continue to your personal AI operating system.</p>
      <form onSubmit={submit} className="auth-form">
        {mode === "signup" && <label>Your name<input value={name} onChange={e=>setName(e.target.value)} autoComplete="name" required placeholder="Your name"/></label>}
        <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} autoComplete="email" required placeholder="you@gmail.com"/></label>
        <label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} minLength={8} required placeholder="At least 8 characters"/></label>
        {error && <div className="auth-error" role="alert">{error}</div>}
        {notice && <div className="auth-notice" role="status">{notice}</div>}
        <button className="auth-submit" disabled={submitting}>{submitting ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}</button>
      </form>
      {googleOAuthEnabled && <>
        <div className="auth-divider"><span>OR</span></div>
        <button type="button" className="auth-secondary" onClick={signInWithGoogle} disabled={submitting}>
          Continue with Google
        </button>
      </>}
      <div className="auth-switch">{mode === "signin" ? "New to Mantu?" : "Already have an account?"} <button onClick={()=>{setMode(mode==="signin"?"signup":"signin");setError("");setNotice("");}}>{mode==="signin"?"Create account":"Sign in"}</button></div>
      <div className="auth-footnote">New accounts may need to verify their email before signing in. Your account and sessions are secured by Neon Auth.</div>
    </section>
  </main>;
}
