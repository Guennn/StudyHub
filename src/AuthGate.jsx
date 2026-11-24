import { useEffect, useState } from "react";
import { supabase } from "./supabase";
import Auth from "./auth.jsx";
import App from "./App.jsx";
import "./AuthGate.css";

export default function AuthGate() {
  const [session, setSession] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let mounted = true;

    async function getSession() {
      const { data, error } = await supabase.auth.getSession();
      if (mounted) {
        if (error) console.error("Session error:", error);
        setSession(data?.session ?? null);
        setLoading(false);
      }
    }

    getSession();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, newSession) => {
      if (mounted) setSession(newSession);
    });

    return () => {
      mounted = false;
      subscription.unsubscribe();
    };
  }, []);

  async function handleLogout() {
    const { error } = await supabase.auth.signOut();
    if (error) alert("Logout failed: " + error.message);
  }

  if (loading) {
    return (
      <div className="auth-gate-loading">
        <div className="auth-gate-spinner" />
        <p>Loading StudyHub...</p>
      </div>
    );
  }

  if (!session) return <Auth onLogin={setSession} />;

  return (
    <div className="auth-gate-app">
      <App onLogout={handleLogout} />
    </div>
  );
}