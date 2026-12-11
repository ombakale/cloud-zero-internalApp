import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { useAuth } from "@/lib/auth";
import { CloudZeroLogo } from "@/components/CloudZeroLogo";
import {
  ArrowRight,
  AlertCircle,
  Lock,
  Mail,
  User as UserIcon,
  Building2,
  Cloud,
  Wallet,
  ShieldCheck,
  Layers,
  ChevronRight,
  Minimize2,
  CheckCircle2,
} from "lucide-react";

const FEATURE_CARDS = [
  {
    code: "[01]",
    title: "Multi-Cloud Monitoring",
    description:
      "Connect AWS Cost Explorer and Azure Cost Management via read-only credentials. View pro-rated monthly totals, daily trends, and service-level breakdowns instantly.",
    footer: "AWS & Azure Ready",
    accent: "obscura-aura",
    icon: Cloud,
  },
  {
    code: "[02]",
    title: "Budget Alerts",
    description:
      "Monitor live budget caps, consumption percentages, and forecasted threshold violations across every linked member account with clear OK vs Exceeded indicators.",
    footer: "Live Alert Webhooks",
    accent: "obscura-ribbed",
    icon: Wallet,
  },
  {
    code: "[03]",
    title: "Zero-Trust Read-Only Access",
    description:
      "Your credentials are used solely for read-only Cost Explorer & ARM Cost queries. No agent daemon runs inside your VPC. Your cluster data stays 100% private.",
    footer: "SOC2 Type II Compliant Ready",
    accent: "obscura-ribbed",
    icon: ShieldCheck,
  },
  {
    code: "[04]",
    title: "Virtual Tagging",
    description:
      "Allocate cloud expenses cleanly across engineering teams, departments, and linked accounts without waiting for upstream infrastructure tagging overhauls.",
    footer: "Retroactive Allocation",
    accent: "obscura-aura",
    icon: Layers,
  },
];

export function LoginPage() {
  const {
    user,
    isAuthenticated,
    loginBasic,
    signupBasic,
    loginWithGoogle,
    loginWithGithub,
    setAuthenticatedUser,
  } = useAuth();
  const navigate = useNavigate();

  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [name, setName] = useState("");
  const [department, setDepartment] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [redirectingProvider, setRedirectingProvider] = useState<"google" | "github" | null>(null);
  const [cardsExpanded, setCardsExpanded] = useState(false);

  const navigateForUser = React.useCallback(
    (u: { role?: string; redirectUrl?: string }) => {
      if (u.role === "admin") {
        navigate("/", { replace: true });
      } else if (u.role === "owner" || u.redirectUrl) {
        navigate(u.redirectUrl || "/linked-accounts", { replace: true });
      } else {
        navigate("/newrequest", { replace: true });
      }
    },
    [navigate]
  );

  React.useEffect(() => {
    if (isAuthenticated && user) {
      navigateForUser(user);
    }
  }, [isAuthenticated, user, navigateForUser]);

  React.useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ssoUserParam = params.get("sso_user");
    const ssoErrorParam = params.get("sso_error");

    if (ssoErrorParam) {
      setError(decodeURIComponent(ssoErrorParam));
      window.history.replaceState({}, document.title, window.location.pathname);
    } else if (ssoUserParam) {
      try {
        let ssoUser: any;
        try {
          ssoUser = JSON.parse(ssoUserParam);
        } catch {
          ssoUser = JSON.parse(decodeURIComponent(ssoUserParam));
        }
        setAuthenticatedUser(ssoUser);
        window.history.replaceState({}, document.title, window.location.pathname);
        navigateForUser(ssoUser);
      } catch (err) {
        console.error("Failed to parse SSO user payload:", err);
        setError("Failed to complete Single Sign-On session.");
      }
    }
  }, [setAuthenticatedUser, navigateForUser]);

  const handleCredentialsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const result =
        mode === "signin"
          ? await loginBasic(email.trim(), password)
          : await signupBasic(name.trim(), email.trim(), password, department.trim() || undefined);

      if (!result.success || !result.user) {
        setError(result.error || "Authentication failed.");
      } else {
        navigateForUser(result.user);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleOAuth = (provider: "google" | "github") => {
    setError(null);
    setRedirectingProvider(provider);
    if (provider === "google") loginWithGoogle();
    else loginWithGithub();
  };

  return (
    <div className="min-h-screen grid lg:grid-cols-12 bg-[#fcfbfc] text-[#121118] relative overflow-hidden selection:bg-indigo-500/20 selection:text-indigo-900">
      {/* Top atmospheric cobalt-violet light bleed */}
      <div className="pointer-events-none fixed -top-36 left-1/4 w-[44rem] h-[18rem] rounded-full obscura-aura opacity-35 blur-3xl" />

      {/* Left Obscura Interactive Showcase */}
      <div className="hidden lg:flex lg:col-span-7 relative flex-col justify-between p-10 xl:p-14">
        <div className="relative z-10 flex items-center justify-between">
          <CloudZeroLogo size="lg" variant="dark" showTag />
          {cardsExpanded && (
            <button
              type="button"
              onClick={() => setCardsExpanded(false)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 bg-[#f6f1f5] hover:bg-white px-3 py-1.5 text-xs font-semibold text-[#121118] shadow-2xs transition-all cursor-pointer"
            >
              <Minimize2 className="w-3.5 h-3.5 text-indigo-600" />
              <span>Collapse</span>
            </button>
          )}
        </div>

        <div className="relative z-10 my-auto flex items-center justify-center py-6">
          {!cardsExpanded ? (
            /* Collapsed: Main Clickable Obscura Poster Card with peeking back card */
            <div className="relative flex items-center justify-center">
              {/* Peeking Back-Left Ribbed Card */}
              <div
                onClick={() => setCardsExpanded(true)}
                className="hidden lg:flex flex-col justify-between w-56 h-72 rounded-2xl bg-[#f4eff3] border border-black/[0.08] shadow-[0_24px_60px_-20px_rgba(18,17,24,0.22)] overflow-hidden absolute -left-16 top-5 -rotate-[5deg] z-0 transition-all duration-500 hover:-left-20 hover:-rotate-[7deg] cursor-pointer"
              >
                <div className="h-14 obscura-ribbed px-4 py-3 flex items-center justify-between text-white">
                  <span className="text-[10px] font-semibold tracking-tight uppercase leading-tight">
                    CloudZero
                  </span>
                </div>
                <div className="p-4 my-auto text-center">
                  <p className="text-xs font-medium text-[#121118]/80 leading-snug">
                    Click to explore
                    <br />
                    all capabilities.
                  </p>
                </div>
                <div className="h-4" />
              </div>

              {/* Main Clickable Hero Obscura Aura Card */}
              <button
                type="button"
                onClick={() => setCardsExpanded(true)}
                className="obscura-float group relative z-10 w-[380px] max-w-full rounded-2xl bg-[#f4eff3] border border-black/[0.08] shadow-[0_36px_90px_-22px_rgba(79,70,229,0.4)] overflow-hidden text-left transition-all duration-500 hover:scale-[1.015] cursor-pointer"
              >
                <div className="obscura-aura p-6 flex flex-col justify-between gap-6 text-white">
                  <div className="flex items-start justify-between">
                    <p className="text-xs font-light tracking-[-0.01em] text-white/90">
                      Click to explore
                      <br />
                      platform capabilities.
                    </p>
                  </div>

                  {/* 4 Feature Headings Preview */}
                  <div className="space-y-2">
                    {FEATURE_CARDS.map((card) => {
                      const Icon = card.icon;
                      return (
                        <div
                          key={card.code}
                          className="flex items-center justify-between rounded-xl bg-white/12 backdrop-blur-md border border-white/15 px-3.5 py-2.5 text-white transition-colors group-hover:bg-white/18"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <Icon className="w-3.5 h-3.5 text-white/85 shrink-0" />
                            <span className="font-display text-xs font-semibold tracking-tight truncate">
                              {card.title}
                            </span>
                          </div>
                          <ChevronRight className="w-3.5 h-3.5 text-white/75 shrink-0" />
                        </div>
                      );
                    })}
                  </div>

                  <div>
                    <h2 className="font-display text-xl font-semibold tracking-[-0.03em] leading-none text-white">
                      CloudZero
                    </h2>
                  </div>
                </div>
              </button>
            </div>
          ) : (
            /* Expanded: 4 Obscura Cards slowly fanning out */
            <div className="w-full max-w-[660px] grid sm:grid-cols-2 gap-4">
              {FEATURE_CARDS.map((card, idx) => {
                const Icon = card.icon;
                return (
                  <div
                    key={card.code}
                    onClick={() => setCardsExpanded(false)}
                    style={{ animationDelay: `${idx * 120}ms` }}
                    className="obscura-expand group rounded-2xl border border-black/[0.08] bg-[#f4eff3] shadow-[0_18px_45px_-20px_rgba(79,70,229,0.28)] overflow-hidden flex flex-col justify-between transition-all duration-500 hover:-translate-y-1 hover:shadow-[0_24px_55px_-18px_rgba(79,70,229,0.36)] cursor-pointer"
                  >
                    {/* Top Obscura Strip */}
                    <div className={`${card.accent} px-5 py-4 flex items-center justify-between text-white`}>
                      <div className="flex items-center gap-2.5">
                        <div className="h-8 w-8 rounded-xl bg-white/15 backdrop-blur-md border border-white/20 flex items-center justify-center">
                          <Icon className="w-4 h-4 text-white" />
                        </div>
                      </div>
                    </div>

                    {/* Card Body */}
                    <div className="p-5 bg-white flex-1 flex flex-col justify-between gap-4">
                      <div className="space-y-2">
                        <h3 className="font-display text-base font-bold tracking-tight text-[#121118]">
                          {card.title}
                        </h3>
                        <p className="text-xs text-[#686375] leading-relaxed">
                          {card.description}
                        </p>
                      </div>

                      <div className="pt-3 border-t border-black/[0.07] flex items-center justify-between">
                        <span className="font-mono text-[11px] font-semibold text-indigo-600">
                          {card.footer}
                        </span>
                        <CheckCircle2 className="w-4 h-4 text-indigo-500 shrink-0" />
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="relative z-10 h-4" />
      </div>

      {/* Right Auth Panel */}
      <div className="lg:col-span-5 flex flex-col justify-center items-center p-6 sm:p-10 relative">
        <div className="relative z-10 w-full max-w-[420px] space-y-6 obscura-in">
          <div className="lg:hidden flex flex-col items-center text-center mb-4">
            <CloudZeroLogo size="lg" variant="dark" showTag />
          </div>

          <div className="space-y-1.5">
            <h1 className="font-display text-2xl sm:text-3xl font-bold tracking-[-0.03em] text-[#121118]">
              {mode === "signin" ? "Sign in to CloudZero" : "Create your account"}
            </h1>
            <p className="text-sm text-[#686375]">
              {mode === "signin"
                ? "Enter your email & password or continue with Google or GitHub."
                : "Register to submit cloud requests and monitor your accounts."}
            </p>
          </div>

          {/* Auth Card */}
          <div className="rounded-2xl border border-black/[0.08] bg-[#f6f1f5]/90 p-6 sm:p-7 shadow-[0_20px_50px_-20px_rgba(18,17,24,0.12)] backdrop-blur-xl space-y-5">
            {/* Mode Switcher */}
            <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-white/80 border border-black/[0.06]">
              <button
                type="button"
                onClick={() => {
                  setMode("signin");
                  setError(null);
                }}
                className={`py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  mode === "signin"
                    ? "bg-[#121118] text-white shadow-xs"
                    : "text-[#686375] hover:text-[#121118]"
                }`}
              >
                Sign In
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode("signup");
                  setError(null);
                }}
                className={`py-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                  mode === "signup"
                    ? "bg-[#121118] text-white shadow-xs"
                    : "text-[#686375] hover:text-[#121118]"
                }`}
              >
                Create Account
              </button>
            </div>

            {error && (
              <div className="p-3.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-700 text-xs flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <form onSubmit={handleCredentialsSubmit} className="space-y-4">
              {mode === "signup" && (
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-medium text-[#121118] mb-1.5">Full Name</label>
                    <div className="relative">
                      <UserIcon className="w-4 h-4 text-[#686375] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        required
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder="Jane Doe"
                        className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white border border-black/10 text-sm text-[#121118] placeholder:text-[#686375]/70 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                      />
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-medium text-[#121118] mb-1.5">Department</label>
                    <div className="relative">
                      <Building2 className="w-4 h-4 text-[#686375] absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={department}
                        onChange={(e) => setDepartment(e.target.value)}
                        placeholder="Engineering"
                        className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white border border-black/10 text-sm text-[#121118] placeholder:text-[#686375]/70 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                      />
                    </div>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-xs font-medium text-[#121118] mb-1.5">Email Address</label>
                <div className="relative">
                  <Mail className="w-4 h-4 text-[#686375] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="you@company.com"
                    autoComplete="email"
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-white border border-black/10 text-sm text-[#121118] placeholder:text-[#686375]/70 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-[#121118] mb-1.5">Password</label>
                <div className="relative">
                  <Lock className="w-4 h-4 text-[#686375] absolute left-3.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    autoComplete={mode === "signin" ? "current-password" : "new-password"}
                    className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-white border border-black/10 text-sm text-[#121118] placeholder:text-[#686375]/70 focus:outline-none focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/15 transition-all"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || !!redirectingProvider}
                className="w-full flex items-center justify-center gap-2 py-2.5 px-5 rounded-xl obscura-aura text-white text-sm font-semibold shadow-lg shadow-indigo-600/25 transition-all hover:opacity-95 active:scale-[0.99] disabled:opacity-60 cursor-pointer"
              >
                <span>
                  {submitting
                    ? mode === "signin"
                      ? "Signing in..."
                      : "Creating account..."
                    : mode === "signin"
                    ? "Sign In"
                    : "Create Account"}
                </span>
                <ArrowRight className="w-4 h-4" />
              </button>
            </form>

            {/* Divider */}
            <div className="relative">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-black/[0.08]" />
              </div>
              <div className="relative flex justify-center text-[11px] uppercase tracking-wider">
                <span className="bg-[#f6f1f5] px-3 text-[#686375]">or continue with</span>
              </div>
            </div>

            {/* Google & GitHub SSO */}
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={() => handleOAuth("google")}
                disabled={submitting || !!redirectingProvider}
                className="flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl bg-white hover:bg-white/80 border border-black/10 text-[#121118] text-xs font-semibold shadow-2xs transition-all disabled:opacity-60 cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0" viewBox="0 0 24 24">
                  <path
                    fill="#EA4335"
                    d="M12 10.2v3.9h5.4c-.2 1.3-1.5 3.9-5.4 3.9-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.8 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 6.8 2.5 2.5 6.8 2.5 12s4.3 9.5 9.5 9.5c5.5 0 9.1-3.9 9.1-9.3 0-.6-.1-1.1-.2-1.6H12z"
                  />
                  <path
                    fill="#34A853"
                    d="M3.6 7.3l3.2 2.3C7.7 7.5 9.7 6 12 6c1.8 0 3.1.8 3.8 1.5l2.6-2.5C16.7 3.4 14.6 2.5 12 2.5 8.3 2.5 5.1 4.6 3.6 7.3z"
                  />
                  <path
                    fill="#FBBC05"
                    d="M12 21.5c2.5 0 4.6-.8 6.2-2.3l-2.9-2.4c-.8.6-1.8 1-3.3 1-3.8 0-5.1-2.5-5.4-3.8l-3.2 2.5C5 19.3 8.2 21.5 12 21.5z"
                  />
                  <path
                    fill="#4285F4"
                    d="M21.1 12.2c0-.6-.1-1.1-.2-1.6H12v3.9h5.4c-.3 1.2-1 2.2-2 2.9l2.9 2.4c1.7-1.6 2.8-4 2.8-7.6z"
                  />
                </svg>
                <span>{redirectingProvider === "google" ? "Redirecting..." : "Google"}</span>
              </button>

              <button
                type="button"
                onClick={() => handleOAuth("github")}
                disabled={submitting || !!redirectingProvider}
                className="flex items-center justify-center gap-2.5 py-2.5 px-4 rounded-xl bg-white hover:bg-white/80 border border-black/10 text-[#121118] text-xs font-semibold shadow-2xs transition-all disabled:opacity-60 cursor-pointer"
              >
                <svg className="w-4 h-4 shrink-0 fill-current" viewBox="0 0 24 24">
                  <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.56 0-.28-.01-1.02-.02-2-3.2.69-3.88-1.54-3.88-1.54-.52-1.33-1.28-1.68-1.28-1.68-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11.1 11.1 0 0 1 5.79 0c2.21-1.49 3.18-1.18 3.18-1.18.63 1.59.23 2.76.11 3.05.74.81 1.19 1.84 1.19 3.1 0 4.42-2.69 5.39-5.26 5.68.41.36.78 1.06.78 2.14 0 1.54-.01 2.79-.01 3.17 0 .31.21.67.8.56A11.51 11.51 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z" />
                </svg>
                <span>{redirectingProvider === "github" ? "Redirecting..." : "GitHub"}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
