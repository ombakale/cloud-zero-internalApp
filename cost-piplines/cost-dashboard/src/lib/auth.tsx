import React, { createContext, useContext, useState } from "react";

export type UserRole = "admin" | "owner" | "basic";

export interface User {
  id: string | number;
  name: string;
  email: string;
  role: UserRole;
  department?: string;
  avatar?: string;
  provider: "credentials" | "google" | "github";
  loginTime: string;
  redirectUrl?: string;
  ownedAccounts?: any[];
}

export interface AuthResult {
  success: boolean;
  user?: User;
  error?: string;
  isNewUser?: boolean;
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isOwner: boolean;
  isBasic: boolean;
  loginAdmin: (password: string, email?: string) => Promise<AuthResult>;
  loginBasic: (email: string, password: string) => Promise<AuthResult>;
  signupBasic: (name: string, email: string, password: string, department?: string) => Promise<AuthResult>;
  loginWithGoogle: () => void;
  loginWithGithub: () => void;
  setAuthenticatedUser: (user: User) => void;
  logout: () => void;
}

const AUTH_STORAGE_KEY = "cloud_dashboard_session_user";

function getStoredUser(): User | null {
  try {
    const local = localStorage.getItem(AUTH_STORAGE_KEY);
    const session = sessionStorage.getItem(AUTH_STORAGE_KEY);
    const stored = local || session;
    if (stored) {
      if (!local && session) {
        try { localStorage.setItem(AUTH_STORAGE_KEY, session); } catch {}
      }
      if (!session && local) {
        try { sessionStorage.setItem(AUTH_STORAGE_KEY, local); } catch {}
      }
      return JSON.parse(stored);
    }
  } catch {
    return null;
  }
  return null;
}

export const ADMIN_CREDENTIALS = {
  email: "dashboard-admin@company.com",
  password: "8iie9gb",
};

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(() => getStoredUser());

  // 1. Admin Login
  const loginAdmin = async (password: string, email: string = ADMIN_CREDENTIALS.email): Promise<AuthResult> => {
    return loginBasic(email, password);
  };

  // 2. Basic Login (Queries SQL Server via /api/auth/login)
  const loginBasic = async (email: string, password: string): Promise<AuthResult> => {
    const normEmail = email.trim().toLowerCase();

    if (!normEmail || !password) {
      return { success: false, error: "Please enter your email and password." };
    }

    try {
      const res = await fetch("/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ email: normEmail, password }),
      });

      const data = await res.json();

      if (!res.ok) {
        return {
          success: false,
          error: data.message || data.error || "Login failed. Please check credentials.",
          isNewUser: data.error === "USER_NOT_FOUND",
        };
      }

      const loggedInUser: User = data.user;
      setUser(loggedInUser);
      try {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(loggedInUser));
        sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(loggedInUser));
      } catch {}
      return { success: true, user: loggedInUser };
    } catch (err: any) {
      console.error("SQL Server Login error:", err);
      return {
        success: false,
        error: "Unable to connect to authentication server. Please check the database connection.",
      };
    }
  };

  // 3. Signup (Persists directly into SQL Server dbo.users via /api/auth/signup)
  const signupBasic = async (
    name: string,
    email: string,
    password: string,
    department: string = "Digital Engineering"
  ): Promise<AuthResult> => {
    const normEmail = email.trim().toLowerCase();
    const finalName = name.trim() || normEmail.split("@")[0].replace(/[._-]/g, " ");

    if (!normEmail || !password) {
      return { success: false, error: "Email and password are required to sign up." };
    }

    try {
      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          name: finalName,
          email: normEmail,
          password,
          department,
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        return {
          success: false,
          error: data.message || data.error || "Signup failed.",
        };
      }

      const newUser: User = data.user;
      setUser(newUser);
      try {
        localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(newUser));
        sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(newUser));
      } catch {}
      return { success: true, user: newUser };
    } catch (err: any) {
      console.error("SQL Server Signup error:", err);
      return {
        success: false,
        error: "Unable to connect to authentication server. Please check the database connection.",
      };
    }
  };

  const loginWithOAuth = (provider: "google" | "github") => {
    const returnTo = `${window.location.origin}/login`;
    window.location.href = `/api/auth/${provider}?return_to=${encodeURIComponent(returnTo)}`;
  };
  const loginWithGoogle = () => loginWithOAuth("google");
  const loginWithGithub = () => loginWithOAuth("github");

  const setAuthenticatedUser = (newUser: User) => {
    setUser(newUser);
    try {
      localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(newUser));
      sessionStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(newUser));
    } catch {}
  };

  const logout = () => {
    setUser(null);
    fetch("/api/auth/logout", { method: "POST", credentials: "include" }).catch(() => {});
    try {
      localStorage.removeItem(AUTH_STORAGE_KEY);
      sessionStorage.removeItem(AUTH_STORAGE_KEY);
    } catch {}
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        isAuthenticated: !!user,
        isAdmin: user?.role === "admin",
        isOwner: user?.role === "owner",
        isBasic: user?.role === "basic",
        loginAdmin,
        loginBasic,
        signupBasic,
        loginWithGoogle,
        loginWithGithub,
        setAuthenticatedUser,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
