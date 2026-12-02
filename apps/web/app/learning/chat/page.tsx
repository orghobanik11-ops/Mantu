'use client';

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, MessageSquare, Plus, Send } from "lucide-react";
import { authClient } from "@/lib/auth-client";

type Conversation = { id: string; title: string; updated_at: string; last_message: string | null };
type ChatMessage = { id: string; role: "user" | "assistant"; content: string; provider?: string | null; model_id?: string | null; verification_status?: string | null; created_at: string };

export default function LearningMasterChatPage() {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const conversationsLoaded = useRef(false);
  const [activeId, setActiveId] = useState("");
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const token = useCallback(async () => {
    const session = await authClient.token() as any;
    return session?.data?.token as string | undefined;
  }, []);

  const loadConversations = useCallback(async () => {
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/conversations", {
        headers: { authorization: "Bearer " + bearer }, cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not load conversations");
      const items = (data.conversations ?? []) as Conversation[];
      setConversations(items);
      if (!conversationsLoaded.current) {
        conversationsLoaded.current = true;
        if (items.length) setActiveId(items[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load conversations");
    } finally {
      setLoading(false);
    }
  }, [token]);

  const loadMessages = useCallback(async (conversationId: string) => {
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/conversations/" + conversationId + "/messages", {
        headers: { authorization: "Bearer " + bearer }, cache: "no-store",
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Could not load conversation");
      setMessages(data.messages ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load conversation");
    }
  }, [token]);

  useEffect(() => { void loadConversations(); }, [loadConversations]);
  useEffect(() => {
    if (activeId) void loadMessages(activeId);
    else setMessages([]);
  }, [activeId, loadMessages]);

  function newConversation() {
    setActiveId("");
    setMessages([]);
    setDraft("");
    setError("");
  }

  async function sendMessage(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const message = draft.trim();
    if (!message || busy) return;
    setBusy(true);
    setError("");
    setDraft("");
    try {
      const bearer = await token();
      if (!bearer) throw new Error("Your session expired. Sign in again.");
      const response = await fetch("/api/learning/chat", {
        method: "POST",
        headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
        body: JSON.stringify({ ...(activeId ? { conversation_id: activeId } : {}), message }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.detail || data.error || "Learning Master could not respond");
      setActiveId(data.conversation_id);
      setMessages(previous => [...previous, data.user_message, data.assistant_message]);
      await loadConversations();
    } catch (err) {
      setDraft(message);
      setError(err instanceof Error ? err.message : "Learning Master could not respond");
    } finally {
      setBusy(false);
    }
  }

  return <main style={{ minHeight: "100vh", background: "var(--background, #0b1020)", color: "var(--foreground, #f5f7fb)", padding: "24px clamp(14px, 3vw, 40px)" }}>
    <div style={{ maxWidth: 1280, margin: "0 auto" }}>
      <header style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, marginBottom: 20 }}>
        <div>
          <Link href="/learning" style={{ display: "inline-flex", alignItems: "center", gap: 7, color: "inherit", opacity: .7, textDecoration: "none", fontSize: 13 }}><ArrowLeft size={15} /> Learning Master dashboard</Link>
          <h1 style={{ fontSize: 26, margin: "10px 0 4px" }}>Talk to Learning Master</h1>
          <p style={{ opacity: .65, margin: 0, fontSize: 13 }}>An independent learning brain. Teacher-model answers are drafts, not verified facts.</p>
        </div>
        <button type="button" onClick={newConversation} style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "10px 13px", borderRadius: 9, border: "1px solid rgba(150,160,190,.25)", background: "rgba(255,255,255,.04)", color: "inherit", cursor: "pointer" }}><Plus size={16} /> New chat</button>
      </header>

      <div style={{ display: "grid", gridTemplateColumns: "minmax(190px, 260px) minmax(0, 1fr)", gap: 16, alignItems: "start" }}>
        <aside style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 14, padding: 12, background: "rgba(255,255,255,.025)" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 13, fontWeight: 650, padding: "7px 6px 12px" }}><MessageSquare size={15} /> Learning conversations</div>
          {loading ? <p style={{ fontSize: 12, opacity: .6 }}>Loading…</p> : conversations.length === 0 ? <p style={{ fontSize: 12, opacity: .6 }}>No conversations yet.</p> : conversations.map(item => <button key={item.id} type="button" onClick={() => setActiveId(item.id)} style={{ width: "100%", textAlign: "left", display: "block", padding: 10, marginBottom: 5, borderRadius: 9, border: activeId === item.id ? "1px solid rgba(110,160,255,.5)" : "1px solid transparent", background: activeId === item.id ? "rgba(80,120,210,.15)" : "transparent", color: "inherit", cursor: "pointer" }}>
            <div style={{ fontSize: 12, fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.title}</div>
            <div style={{ fontSize: 11, opacity: .55, marginTop: 4, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{item.last_message ?? "No messages"}</div>
          </button>)}
        </aside>

        <section style={{ border: "1px solid rgba(150,160,190,.18)", borderRadius: 14, background: "rgba(255,255,255,.025)", overflow: "hidden" }}>
          <div style={{ minHeight: "52vh", maxHeight: "62vh", overflowY: "auto", padding: "clamp(14px, 3vw, 26px)", display: "grid", alignContent: "start", gap: 14 }}>
            {messages.length === 0 && <div style={{ margin: "auto", maxWidth: 520, textAlign: "center", padding: 30 }}>
              <h2 style={{ fontSize: 20 }}>Start a learning conversation</h2>
              <p style={{ fontSize: 13, opacity: .65, lineHeight: 1.6 }}>Ask it to explain a topic from first principles, challenge its understanding, or test what it has learned. It will compare independent teacher-model drafts before responding.</p>
            </div>}
            {messages.map(message => <article key={message.id} style={{ maxWidth: "min(820px, 95%)", justifySelf: message.role === "user" ? "end" : "start", padding: 14, borderRadius: 12, background: message.role === "user" ? "rgba(70,110,190,.18)" : "rgba(255,255,255,.045)", border: "1px solid rgba(150,160,190,.14)" }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, fontSize: 11, opacity: .6, marginBottom: 8 }}>
                <strong>{message.role === "user" ? "You" : "Mantu Learning Master"}</strong>
                {message.role === "assistant" && <span>{message.provider ?? "AI"} · {message.model_id ?? "synthesis"} · {message.verification_status ?? "unverified"}</span>}
              </div>
              <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontSize: 13, lineHeight: 1.7 }}>{message.content}</div>
            </article>)}
            {busy && <p style={{ fontSize: 12, opacity: .6 }}>Learning Master is comparing teacher responses…</p>}
          </div>
          {error && <p role="alert" style={{ color: "#ffaaa8", padding: "0 16px", fontSize: 12 }}>{error}</p>}
          <form onSubmit={sendMessage} style={{ padding: 14, borderTop: "1px solid rgba(150,160,190,.16)", display: "grid", gap: 9 }}>
            <textarea value={draft} onChange={event => setDraft(event.target.value)} required maxLength={4000} rows={3} placeholder="Ask Learning Master something…" style={{ width: "100%", resize: "vertical", padding: 12, borderRadius: 9, border: "1px solid rgba(150,160,190,.22)", background: "rgba(0,0,0,.18)", color: "inherit", font: "inherit", fontSize: 13 }} />
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10 }}>
              <small style={{ opacity: .55 }}>Responses remain unverified until independent evidence is reviewed.</small>
              <button type="submit" disabled={busy || !draft.trim()} style={{ display: "inline-flex", alignItems: "center", gap: 7, padding: "9px 14px", borderRadius: 8, border: 0, background: "#355b9b", color: "white", cursor: "pointer", opacity: busy || !draft.trim() ? .55 : 1 }}><Send size={14} /> Send</button>
            </div>
          </form>
        </section>
      </div>
    </div>
  </main>;
}
