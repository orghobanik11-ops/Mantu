"use client";

import { FormEvent, useEffect, useState } from "react";
import { AudioLines, ShieldCheck } from "lucide-react";
import { authClient } from "@/lib/auth-client";

type AuthUser = { id: string; name?: string | null; email?: string | null };

export function AuthGate({ children }: { children: (user: AuthUser) => React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [otp, setOtp] = useState("");
  const [verificationPending, setVerificationPending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let alive = true;
    authClient.getSession().then((result: any) => {
      if (alive) setUser(result?.data?.user ?? result?.data?.session?.user ?? null);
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
      if (mode === "signup") {
        const result: any = await authClient.signUp.email({ name: name.trim(), email: email.trim(), password });
        if (result?.error) {
          const code = String(result.error.code ?? "").toLowerCase();
          const message = String(result.error.message ?? "");
          if (code.includes("email_not_verified") || message.toLowerCase().includes("verify your email")) {
            setVerificationPending(true);
            setNotice("Your account was created. Enter the six-digit verification code sent to your email.");
            return;
          }
          throw new Error(message || "Account creation failed");
        }
        setVerificationPending(true);
        setNotice("A six-digit verification code has been sent to your email. Enter it below to activate your account.");
        return;
      }

      const result: any = await authClient.signIn.email({ email: email.trim(), password });
      if (result?.error) {
        const code = String(result.error.code ?? "").toLowerCase();
        const message = String(result.error.message ?? "");
        if (code.includes("email_not_verified") || message.toLowerCase().includes("verify your email")) {
          setVerificationPending(true);
          setNotice("Your email needs verification. Check your inbox for the six-digit code.");
          return;
        }
        throw new Error(message || "Authentication failed");
      }
      const session: any = await authClient.getSession();
      const signedInUser = session?.data?.user ?? session?.data?.session?.user ?? result?.data?.user;
      if (!signedInUser) throw new Error("Sign-in completed, but the session could not be restored. Please retry.");
      setUser(signedInUser);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function verifyEmail(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setError("");
    setNotice("");
    try {
      const client = authClient as any;
      const result = await client.emailOtp.verifyEmail({ email: email.trim(), otp: otp.trim() });
      if (result?.error) throw new Error(result.error.message || "The verification code was not accepted");
      let session: any = await authClient.getSession();
      let signedInUser = session?.data?.user ?? session?.data?.session?.user;
      if (!signedInUser) {
        const signedIn: any = await authClient.signIn.email({ email: email.trim(), password });
        if (signedIn?.error) throw new Error(signedIn.error.message || "Email verified. Please sign in again.");
        session = await authClient.getSession();
        signedInUser = session?.data?.user ?? session?.data?.session?.user ?? signedIn?.data?.user;
      }
      if (!signedInUser) throw new Error("Email verified. Please sign in again to continue.");
      setUser(signedInUser);
      setVerificationPending(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Email verification failed");
    } finally {
      setSubmitting(false);
    }
  }

  async function resendCode() {
    setResending(true);
    setError("");
    setNotice("");
    try {
      const client = authClient as any;
      const result = await client.emailOtp.sendVerificationOtp({ email: email.trim(), type: "email-verification" });
      if (result?.error) throw new Error(result.error.message || "Could not resend the verification code");
      setNotice("A new verification code has been sent. Use the latest code from your inbox.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not resend the verification code");
    } finally {
      setResending(false);
    }
  }

  if (user) return <>{children(user)}</>;
  if (loading) return <main className="auth-shell"><div className="auth-card"><div className="auth-logo"><AudioLines size={20}/></div><p>Connecting to Mantu securely…</p></div></main>;

  return <main className="auth-shell">
    <div className="auth-glow"/>
    <section className="auth-card">
      <div className="auth-logo"><AudioLines size={21}/></div>
      <div className="auth-eyebrow"><ShieldCheck size={12}/> PRIVATE PERSONAL WORKSPACE</div>
      <h1>{verificationPending ? "Verify your email." : mode === "signin" ? "Welcome back." : "Create your workspace."}</h1>
      <p className="auth-subtitle">{verificationPending ? `Enter the six-digit code sent to ${email}.` : "Sign in to continue to your personal AI operating system."}</p>
      {verificationPending ? (
        <form onSubmit={verifyEmail} className="auth-form">
          <label>Verification code<input value={otp} onChange={e=>setOtp(e.target.value.replace(/\D/g,"").slice(0,6))} inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" minLength={6} maxLength={6} required placeholder="123456"/></label>
          {notice && <div className="auth-notice" role="status">{notice}</div>}
          {error && <div className="auth-error" role="alert">{error}</div>}
          <button className="auth-submit" disabled={submitting||otp.length!==6}>{submitting ? "Verifying…" : "Verify email"}</button>
          <button type="button" className="auth-secondary" onClick={resendCode} disabled={resending}>{resending ? "Sending…" : "Resend code"}</button>
        </form>
      ) : (
        <form onSubmit={submit} className="auth-form">
          {mode === "signup" && <label>Your name<input value={name} onChange={e=>setName(e.target.value)} autoComplete="name" required placeholder="Your name"/></label>}
          <label>Email address<input type="email" value={email} onChange={e=>setEmail(e.target.value)} autoComplete="email" required placeholder="you@example.com"/></label>
          <label>Password<input type="password" value={password} onChange={e=>setPassword(e.target.value)} autoComplete={mode === "signup" ? "new-password" : "current-password"} minLength={8} required placeholder="At least 8 characters"/></label>
          {error && <div className="auth-error" role="alert">{error}</div>}
          <button className="auth-submit" disabled={submitting}>{submitting ? "Please wait…" : mode === "signin" ? "Sign in" : "Create account"}</button>
        </form>
      )}
      <div className="auth-switch">{verificationPending ? "Already verified?" : mode === "signin" ? "New to Mantu?" : "Already have an account?"} <button onClick={()=>{setVerificationPending(false);setMode("signin");setOtp("");setError("");setNotice("");}}>{verificationPending ? "Sign in" : mode==="signin"?"Create account":"Sign in"}</button></div>
      <div className="auth-footnote">Your account and sessions are secured by Neon Auth.</div>
    </section>
  </main>;
}
