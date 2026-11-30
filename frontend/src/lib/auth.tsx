"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { api, sessionExpired, setRemember, setToken } from "./api";
import type { Role, User } from "./types";

interface AuthCtx {
  user: User | null;
  loading: boolean;
  login(username: string, password: string, remember?: boolean): Promise<User>;
  logout(): Promise<void>;
  setUser(u: User): void;
  reload(): Promise<void>;
}

const Ctx = createContext<AuthCtx | null>(null);

export function homeFor(role: Role): string {
  return role === "admin" ? "/admin" : role === "teacher" ? "/teacher" : "/student";
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const reload = useCallback(async () => {
    try {
      if (sessionExpired()) {
        await api("/auth/logout", { method: "POST", noRedirect: true }).catch(() => undefined);
        setToken(null);
        setRemember(null);
        setUser(null);
        return;
      }
      const me = await api<User>("/auth/me", { noRedirect: true });
      setUser(me);
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const login = async (username: string, password: string, remember = true) => {
    const data = await api<{ access_token: string; user: User }>("/auth/login", { body: { username, password } });
    setRemember(remember);
    setToken(data.access_token);
    setUser(data.user);
    return data.user;
  };

  const logout = async () => {
    try {
      await api("/auth/logout", { method: "POST", noRedirect: true });
    } catch {
      /* */
    }
    setToken(null);
    setRemember(null);
    setUser(null);
    location.href = "/login";
  };

  return <Ctx.Provider value={{ user, loading, login, logout, setUser, reload }}>{children}</Ctx.Provider>;
}

export function useAuth(): AuthCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error("AuthProvider yo'q");
  return c;
}

/** Sahifani rol bo'yicha himoyalaydi. */
export function useRequireRole(roles: Role[]) {
  const { user, loading } = useAuth();
  const router = useRouter();
  const allowed = !!user && roles.includes(user.role);
  useEffect(() => {
    if (loading) return;
    if (!user) router.replace("/login");
    else if (user.must_change_password) router.replace("/change-password");
    else if (!roles.includes(user.role)) router.replace(homeFor(user.role));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, loading]);
  return { user, ready: !loading && allowed && !user?.must_change_password };
}
