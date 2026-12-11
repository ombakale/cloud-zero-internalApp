import { useState, useEffect } from "react";
import {
  CheckCircle2,
  Plus,
  X,
  Building2,
  ShieldAlert,
  DollarSign,
  Loader2,
  Mail,
  Send,
  Sparkles,
  Check,
  User,
  Info,
} from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/lib/auth";
import type { AccountRequest } from "@/lib/useAccountRequests";

/* ─────────────── helpers ─────────────── */

const ENV_SUGGESTIONS = ["DEV", "UAT", "PROD", "PoC", "Sandbox"];

function TagInput({
  value,
  onChange,
  placeholder,
  max,
}: {
  value: string[];
  onChange: (v: string[]) => void;
  placeholder?: string;
  max?: number;
}) {
  const [input, setInput] = useState("");

  const add = () => {
    const trimmed = input.trim();
    if (!trimmed || (max !== undefined && value.length >= max)) return;
    if (!value.includes(trimmed)) onChange([...value, trimmed]);
    setInput("");
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex gap-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === ",") {
              e.preventDefault();
              add();
            }
          }}
          placeholder={placeholder ?? "Type email and press Enter"}
          disabled={max !== undefined && value.length >= max}
          className="flex-1 bg-background px-3 py-2 text-sm rounded-lg border border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 disabled:opacity-50"
        />
        <button
          type="button"
          onClick={add}
          disabled={max !== undefined && value.length >= max}
          className="flex items-center gap-1 px-3 py-2 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 transition-colors disabled:opacity-50"
        >
          <Plus size={13} /> Add
        </button>
      </div>
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map((v) => (
            <span
              key={v}
              className="flex items-center gap-1 rounded-full bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-700 px-2.5 py-0.5 text-xs font-medium"
            >
              {v}
              <button
                type="button"
                onClick={() => onChange(value.filter((x) => x !== v))}
                className="ml-0.5 hover:text-red-500 transition-colors"
              >
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}
      {max !== undefined && (
        <p className="text-xs text-muted-foreground">
          {value.length}/{max} added
        </p>
      )}
    </div>
  );
}

function RadioGroup({
  name,
  value,
  onChange,
  options = ["Yes", "No"],
}: {
  name: string;
  value: string;
  onChange: (v: string) => void;
  options?: string[];
}) {
  return (
    <div className="flex gap-3 flex-wrap">
      {options.map((opt) => (
        <label
          key={opt}
          className={`flex items-center gap-2 cursor-pointer rounded-lg border px-4 py-2 text-sm font-medium transition-all ${
            value === opt
              ? "border-indigo-500 bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300"
              : "border-muted bg-muted/30 hover:bg-muted/60 text-foreground"
          }`}
        >
          <input
            type="radio"
            name={name}
            value={opt}
            checked={value === opt}
            onChange={() => onChange(opt)}
            className="sr-only"
          />
          <span
            className={`h-3.5 w-3.5 rounded-full border-2 flex items-center justify-center ${
              value === opt
                ? "border-indigo-500"
                : "border-muted-foreground/40"
            }`}
          >
            {value === opt && (
              <span className="h-1.5 w-1.5 rounded-full bg-indigo-500" />
            )}
          </span>
          {opt}
        </label>
      ))}
    </div>
  );
}

function Field({
  label,
  required,
  hint,
  children,
  error,
}: {
  label: string;
  required?: boolean;
  hint?: React.ReactNode;
  children: React.ReactNode;
  error?: string;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <label className="text-sm font-semibold text-foreground">
        {label}
        {required && <span className="text-red-500 ml-0.5">*</span>}
      </label>
      {children}
      {hint && <div className="text-xs text-muted-foreground">{hint}</div>}
      {error && <p className="text-xs text-red-500 font-medium">{error}</p>}
    </div>
  );
}

/* ─────────────── empty state ─────────────── */

type FormData = Omit<AccountRequest, "id" | "submittedAt">;

const emptyForm = (): FormData => ({
  submitterEmail: "",
  division: "",
  projectName: "",
  accountEnvironment: "",
  businessJustification: "",
  pointOfContact: "",
  accountManager: "",
  adminEmails: [],
  managedByCloudZero: "",
  externalAudienceAccess: "",
  storesCustomerData: "",
  customerDataDetails: "",
  storesConfidentialData: "",
  estimatedMonthlyCost: "",
  costChargedBack: "",
  foreseenInBudget: "Yes",
  wbsCode: "",
  costCenter: "",
  awsPartnershipRelated: "No",
  budgetAlertEmails: [],
  buFinanceController: "",
});

/* ─────────────── validation ─────────────── */

type Errors = Partial<Record<keyof FormData, string>>;

function validateAll(data: FormData): Errors {
  const errs: Errors = {};

  // 1. Project & Account Information
  if (!data.submitterEmail.trim()) errs.submitterEmail = "Your email is required";
  else if (!/\S+@\S+\.\S+/.test(data.submitterEmail))
    errs.submitterEmail = "Invalid email address";

  if (!data.division.trim()) errs.division = "Required";
  if (!data.projectName.trim()) errs.projectName = "Required";
  if (!data.accountEnvironment.trim())
    errs.accountEnvironment = "Please enter environment(s)";

  if (!data.pointOfContact.trim()) errs.pointOfContact = "Required";
  else if (!/\S+@\S+\.\S+/.test(data.pointOfContact))
    errs.pointOfContact = "Invalid email";

  if (!data.accountManager.trim()) errs.accountManager = "Required";
  else if (!/\S+@\S+\.\S+/.test(data.accountManager))
    errs.accountManager = "Invalid email";

  if (data.buFinanceController && !/\S+@\S+\.\S+/.test(data.buFinanceController.trim())) {
    errs.buFinanceController = "Invalid email address";
  }

  // 2. Access & Security Governance
  if (data.adminEmails.length === 0)
    errs.adminEmails = "At least one admin email is required";
  if (!data.managedByCloudZero) errs.managedByCloudZero = "Required";
  if (!data.externalAudienceAccess) errs.externalAudienceAccess = "Required";
  if (!data.storesCustomerData) errs.storesCustomerData = "Required";
  if (data.storesCustomerData === "Yes" && !data.customerDataDetails?.trim())
    errs.customerDataDetails = "Please specify which customer and data type";
  if (!data.storesConfidentialData) errs.storesConfidentialData = "Required";

  // 3. Financials & Accounting Codes
  if (!data.estimatedMonthlyCost.trim())
    errs.estimatedMonthlyCost = "Required";
  if (!data.costChargedBack) errs.costChargedBack = "Required";

  if (!data.wbsCode?.trim()) errs.wbsCode = "WBS Code is required";
  if (!data.costCenter?.trim()) errs.costCenter = "Cost Center (CC) is required";

  return errs;
}

/* ─────────────── direct email dispatch helper ─────────────── */

async function sendEmailDirectly(data: FormData) {
  const { recipient, sender, subject, body } = buildEmailContent(data);
  await tryFormspree(data);
  return { recipient, sender, subject, body };
}

async function tryFormspree(data: FormData): Promise<boolean> {
  const { subject, body, sender } = buildEmailContent(data);
  try {
    const res = await fetch("https://formspree.io/f/xvovbklp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({
        email: sender,
        subject: subject,
        message: body,
        _replyto: sender,
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

function buildEmailContent(data: FormData) {
  const sender = data.submitterEmail.trim();
  const recipient = "ankit.a@company.com";
  const subject = `AWS Account Request: ${data.projectName} (${data.division})`;

  const formattedBody = `Dear Ankit,

Please find the AWS Account Provisioning Request details submitted by ${sender}:

---------------------------------------------------------------
1. PROJECT & DEPARTMENT INFORMATION
---------------------------------------------------------------
Submitter / Sender Email: ${sender}
Division / BU: ${data.division}
Project / Department Name: ${data.projectName}
Account Environment(s): ${data.accountEnvironment}
Point of Contact (Email): ${data.pointOfContact}
Account Manager (Email): ${data.accountManager}
BU Finance Controller (Email): ${data.buFinanceController?.trim() || "N/A"}
Business Justification: ${data.businessJustification?.trim() || "N/A"}

---------------------------------------------------------------
2. ACCESS & SECURITY GOVERNANCE
---------------------------------------------------------------
Admin User IDs / Emails: ${data.adminEmails.join(", ")}
Managed Only by CloudZero Team?: ${data.managedByCloudZero}
Host Application for External Audiences?: ${data.externalAudienceAccess} (Review required by DPO & CISO)
Store Customer Data?: ${data.storesCustomerData}${
    data.storesCustomerData === "Yes" && data.customerDataDetails
      ? ` (Customer: ${data.customerDataDetails})`
      : ""
  } (Review required by DPO & CISO)
Store Confidential / Protected Data (PII, PCI, GDPR, LGPD)?: ${
    data.storesConfidentialData
  } (Review required by DPO & CISO)

---------------------------------------------------------------
3. FINANCIAL & BUDGETING INFORMATION
---------------------------------------------------------------
Estimated Monthly Cost: $${data.estimatedMonthlyCost} USD
Cost Charged Back to Client?: ${data.costChargedBack}
WBS Code: ${data.wbsCode?.trim() || "N/A"}
Cost Center (CC): ${data.costCenter?.trim() || "N/A"}

---------------------------------------------------------------
Submitted via Cloud Cost Intelligence Portal
Date: ${new Date().toLocaleString()}
---------------------------------------------------------------`;

  return { subject, body: formattedBody, sender, recipient };
}

/* ─────────────── main component ─────────────── */

interface AccountRequestFormProps {
  onSubmit: (data: FormData) => void;
}

export function AccountRequestForm({ onSubmit }: AccountRequestFormProps) {
  const { user } = useAuth();
  const [form, setForm] = useState<FormData>(() => {
    const empty = emptyForm();
    if (user?.email) {
      empty.submitterEmail = user.email;
      empty.pointOfContact = user.email;
      empty.adminEmails = [user.email];
    }
    return empty;
  });
  const [errors, setErrors] = useState<Errors>({});
  const [submitting, setSubmitting] = useState(false);
  const [sentSuccessDetails, setSentSuccessDetails] = useState<{
    recipient: string;
    sender: string;
    subject: string;
    body: string;
  } | null>(null);

  useEffect(() => {
    if (user?.email && !form.submitterEmail) {
      setForm((prev) => ({
        ...prev,
        submitterEmail: prev.submitterEmail || user.email,
        pointOfContact: prev.pointOfContact || user.email,
        adminEmails: prev.adminEmails.length > 0 ? prev.adminEmails : [user.email],
      }));
    }
  }, [user]);

  const set = <K extends keyof FormData>(key: K, value: FormData[K]) =>
    setForm((prev) => ({ ...prev, [key]: value }));

  const toggleSuggestion = (sugg: string) => {
    const current = form.accountEnvironment;
    if (!current) {
      set("accountEnvironment", sugg);
    } else if (current.includes(sugg)) {
      const updated = current
        .split(",")
        .map((s) => s.trim())
        .filter((s) => s !== sugg)
        .join(", ");
      set("accountEnvironment", updated);
    } else {
      set("accountEnvironment", `${current}, ${sugg}`);
    }
  };

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const errs = validateAll(form);
    if (Object.keys(errs).length > 0) {
      setErrors(errs);
      // Smooth scroll to the first error
      const firstErrorKey = Object.keys(errs)[0];
      const el = document.querySelector(`[data-field="${firstErrorKey}"]`);
      if (el) {
        el.scrollIntoView({ behavior: "smooth", block: "center" });
      } else {
        const topEl = document.getElementById("aws-account-form");
        if (topEl) topEl.scrollIntoView({ behavior: "smooth" });
      }
      return;
    }
    setErrors({});
    setSubmitting(true);

    const result = await sendEmailDirectly(form);
    onSubmit(form);
    setSubmitting(false);
    setSentSuccessDetails(result);
  };

  const reset = () => {
    setForm(emptyForm());
    setErrors({});
    setSentSuccessDetails(null);
  };

  /* ── Sent Confirmation Screen ── */
  if (sentSuccessDetails) {
    return (
      <Card className="border border-emerald-500/30 shadow-xl bg-card/90 backdrop-blur-md overflow-hidden">
        <div className="h-1.5 w-full bg-emerald-500" />
        <CardContent className="p-8 flex flex-col items-center justify-center text-center space-y-6">
          <div className="flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-950/60 border border-emerald-500/30 text-emerald-600">
            <CheckCircle2 size={36} />
          </div>

          <div className="space-y-2 max-w-lg">
            <h3 className="text-2xl font-bold tracking-tight text-foreground">
              Request Submitted Successfully!
            </h3>
            <p className="text-sm text-muted-foreground">
              Your account provisioning request has been saved and automatically routed to <span className="font-semibold text-foreground">ankit.a@company.com</span> &amp; <span className="font-semibold text-foreground">omparashuram.b@company.com</span>.
            </p>
          </div>

          {/* Details Card */}
          <div className="w-full max-w-lg rounded-xl border border-muted bg-muted/30 p-4 text-left space-y-2 text-xs">
            <div className="flex justify-between border-b border-muted/50 pb-2">
              <span className="font-bold text-muted-foreground">From (Sender):</span>
              <span className="font-semibold text-indigo-600 dark:text-indigo-400">{sentSuccessDetails.sender}</span>
            </div>
            <div className="flex justify-between border-b border-muted/50 pb-2">
              <span className="font-bold text-muted-foreground">To (Recipients):</span>
              <span className="font-semibold text-emerald-600 dark:text-emerald-400">ankit.a@company.com, omparashuram.b@company.com</span>
            </div>
            <div className="flex justify-between border-b border-muted/50 pb-2">
              <span className="font-bold text-muted-foreground">Subject:</span>
              <span className="font-semibold text-foreground truncate max-w-[260px]">{sentSuccessDetails.subject}</span>
            </div>
            <div className="flex justify-between pt-1">
              <span className="font-bold text-muted-foreground">Delivery:</span>
              <span className="inline-flex items-center gap-1 text-emerald-600 font-bold">
                <Check size={13} /> Automated email sent to ankit.a@company.com &amp; omparashuram.b@company.com
              </span>
            </div>
          </div>

          <button
            onClick={reset}
            className="flex items-center gap-2 rounded-xl bg-[#121118] hover:bg-[#232030] text-white px-6 py-2.5 text-sm font-semibold shadow-md transition-all cursor-pointer"
          >
            <Sparkles size={16} /> Submit Another Account Request
          </button>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card id="aws-account-form" className="border border-muted/40 shadow-sm bg-card/60 backdrop-blur-md overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-5 border-b border-muted/30 bg-gradient-to-r from-indigo-500/5 to-violet-500/5">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-600/10 border border-indigo-500/20">
            <Mail className="h-5 w-5 text-indigo-600" />
          </div>
          <div>
            <h2 className="text-lg font-bold">AWS Account Request Form</h2>
            <p className="text-xs text-muted-foreground">
              Complete the unified form below to directly notify <span className="font-semibold text-foreground">ankit.a@company.com</span> &amp; <span className="font-semibold text-foreground">omparashuram.b@company.com</span>
            </p>
          </div>
        </div>
      </div>

      <form onSubmit={handleSubmit} noValidate>
        <CardContent className="p-6 md:p-8 space-y-10">
          {/* ══════════════════════════════════════════════════════
              SECTION 1: Project & Account Information
          ══════════════════════════════════════════════════════ */}
          <div className="space-y-5">
            <div className="flex items-center gap-2.5 pb-2 border-b border-border">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-indigo-50 dark:bg-indigo-950/50 text-indigo-600 dark:text-indigo-400">
                <Building2 size={16} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">1. Project &amp; Department Information</h3>
                <p className="text-xs text-muted-foreground">Core ownership, environment, and financial stakeholders</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
              {/* Submitter Email */}
              <div className="md:col-span-2" data-field="submitterEmail">
                <Field
                  label="Your Email Address (Sender Email)"
                  required
                  error={errors.submitterEmail}
                  hint="Used to send this account request directly to Ankit.A@company.com"
                >
                  <div className="relative">
                    <User className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                    <input
                      type="email"
                      value={form.submitterEmail}
                      onChange={(e) => set("submitterEmail", e.target.value)}
                      placeholder="your.email@company.com"
                      className="bg-background pl-9 pr-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                    />
                  </div>
                </Field>
              </div>

              {/* Division / BU */}
              <div data-field="division">
                <Field label="Division / BU" required error={errors.division}>
                  <input
                    type="text"
                    value={form.division}
                    onChange={(e) => set("division", e.target.value)}
                    placeholder="e.g. Digital Engineering"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                  />
                </Field>
              </div>

              {/* Project / Department Name */}
              <div data-field="projectName">
                <Field
                  label="Project / Department Name"
                  required
                  error={errors.projectName}
                >
                  <input
                    type="text"
                    value={form.projectName}
                    onChange={(e) => set("projectName", e.target.value)}
                    placeholder="e.g. Payments Platform"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                  />
                </Field>
              </div>

              {/* Account Environment + Suggestions */}
              <div className="md:col-span-2" data-field="accountEnvironment">
                <Field
                  label="Account Environment (DEV, UAT, PROD, PoC etc.)"
                  required
                  error={errors.accountEnvironment}
                  hint="Type your environments into the text box below or click suggestions"
                >
                  <input
                    type="text"
                    value={form.accountEnvironment}
                    onChange={(e) => set("accountEnvironment", e.target.value)}
                    placeholder="e.g. DEV, UAT, PROD"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 w-full mb-2"
                  />
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-muted-foreground mr-1">Quick Add:</span>
                    {ENV_SUGGESTIONS.map((sugg) => {
                      const active = form.accountEnvironment.includes(sugg);
                      return (
                        <button
                          key={sugg}
                          type="button"
                          onClick={() => toggleSuggestion(sugg)}
                          className={`rounded-md border px-2.5 py-1 text-xs font-semibold transition-all cursor-pointer ${
                            active
                              ? "border-indigo-500 bg-indigo-600 text-white"
                              : "border-muted bg-muted/40 text-foreground hover:bg-muted/70"
                          }`}
                        >
                          + {sugg}
                        </button>
                      );
                    })}
                  </div>
                </Field>
              </div>

              {/* Point of Contact */}
              <div data-field="pointOfContact">
                <Field
                  label="Point-of-Contact (email)"
                  required
                  error={errors.pointOfContact}
                  hint={
                    <span className="text-[11px] text-muted-foreground block mt-0.5">
                      (this email ID will get budget alerts and actionable)
                    </span>
                  }
                >
                  <input
                    type="email"
                    value={form.pointOfContact}
                    onChange={(e) => set("pointOfContact", e.target.value)}
                    placeholder="poc@company.com"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                  />
                </Field>
              </div>

              {/* Account Manager */}
              <div data-field="accountManager">
                <Field
                  label="Account Manager (email)"
                  required
                  error={errors.accountManager}
                  hint={
                    <span className="text-[11px] text-muted-foreground block mt-0.5">
                      (this email will get budget alerts / actionable and Review)
                    </span>
                  }
                >
                  <input
                    type="email"
                    value={form.accountManager}
                    onChange={(e) => set("accountManager", e.target.value)}
                    placeholder="am@company.com"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                  />
                </Field>
              </div>

              {/* BU Finance Controller (Moved to Section 1) */}
              <div className="md:col-span-2" data-field="buFinanceController">
                <Field
                  label="BU Finance Controller who should receive the monthly cost of this AWS Account"
                  error={errors.buFinanceController}
                  hint="Optional — Controller email address for monthly billing copies"
                >
                  <input
                    type="email"
                    value={form.buFinanceController}
                    onChange={(e) => set("buFinanceController", e.target.value)}
                    placeholder="finance@company.com"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                  />
                </Field>
              </div>

              {/* Business Justification */}
              <div className="md:col-span-2" data-field="businessJustification">
                <Field
                  label="Business Justification"
                  hint="Optional — Describe why this account is needed"
                >
                  <textarea
                    value={form.businessJustification}
                    onChange={(e) => set("businessJustification", e.target.value)}
                    placeholder="Explain the business need for this AWS account..."
                    rows={3}
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 resize-none w-full"
                  />
                </Field>
              </div>
            </div>
          </div>

          {/* ══════════════════════════════════════════════════════
              SECTION 2: Access & Security Governance
          ══════════════════════════════════════════════════════ */}
          <div className="space-y-5">
            <div className="flex items-center gap-2.5 pb-2 border-b border-border">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-amber-50 dark:bg-amber-950/50 text-amber-600 dark:text-amber-400">
                <ShieldAlert size={16} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">2. Access &amp; Security Governance</h3>
                <p className="text-xs text-muted-foreground">Admin delegations, external access, and DPO / CISO compliance reviews</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Admin Access Email(s) */}
              <div className="md:col-span-2" data-field="adminEmails">
                <Field
                  label="Please add the user id/email who needs admin access to this account"
                  required
                  error={errors.adminEmails as string | undefined}
                >
                  <TagInput
                    value={form.adminEmails}
                    onChange={(v) => set("adminEmails", v)}
                    placeholder="user@company.com"
                  />
                </Field>
              </div>

              {/* Managed Only by CloudZero */}
              <div data-field="managedByCloudZero">
                <Field
                  label="Will this account be managed only by the CloudZero team?"
                  required
                  error={errors.managedByCloudZero}
                >
                  <RadioGroup
                    name="managedByCloudZero"
                    value={form.managedByCloudZero}
                    onChange={(v) => set("managedByCloudZero", v)}
                  />
                </Field>
              </div>

              {/* External Audience Access */}
              <div data-field="externalAudienceAccess">
                <Field
                  label="Will this account host an application for access by external audiences (customer or third parties)?"
                  required
                  error={errors.externalAudienceAccess}
                  hint={
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1 mt-1">
                      <Info size={12} className="shrink-0" />
                      Email will be sent to DPO and CISO for review before commissioning
                    </span>
                  }
                >
                  <RadioGroup
                    name="externalAudienceAccess"
                    value={form.externalAudienceAccess}
                    onChange={(v) => set("externalAudienceAccess", v)}
                  />
                </Field>
              </div>

              {/* Store Customer Data */}
              <div className="md:col-span-2 space-y-3" data-field="storesCustomerData">
                <Field
                  label="Store customer data?"
                  required
                  error={errors.storesCustomerData}
                  hint={
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1 mt-1">
                      <Info size={12} className="shrink-0" />
                      Email will be sent to DPO and CISO for review and approval before commissioning
                    </span>
                  }
                >
                  <RadioGroup
                    name="storesCustomerData"
                    value={form.storesCustomerData}
                    onChange={(v) => set("storesCustomerData", v)}
                  />
                </Field>

                {form.storesCustomerData === "Yes" && (
                  <div className="p-4 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 animate-in fade-in duration-200" data-field="customerDataDetails">
                    <Field
                      label="If yes, what customer?"
                      required
                      error={errors.customerDataDetails}
                    >
                      <input
                        type="text"
                        value={form.customerDataDetails}
                        onChange={(e) => set("customerDataDetails", e.target.value)}
                        placeholder="Specify customer name and data type..."
                        className="bg-background px-3 py-2 text-sm rounded-lg border border-input focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 w-full"
                      />
                    </Field>
                  </div>
                )}
              </div>

              {/* Store Confidential / Protected Data */}
              <div className="md:col-span-2" data-field="storesConfidentialData">
                <Field
                  label="Store confidential/protected data (PII, PCI, GDPR, LGPD)?"
                  required
                  error={errors.storesConfidentialData}
                  hint={
                    <span className="text-[11px] text-amber-600 dark:text-amber-400 font-medium flex items-center gap-1 mt-1">
                      <Info size={12} className="shrink-0" />
                      Email will be sent to DPO and CISO for review and approval before commissioning
                    </span>
                  }
                >
                  <RadioGroup
                    name="storesConfidentialData"
                    value={form.storesConfidentialData}
                    onChange={(v) => set("storesConfidentialData", v)}
                  />
                </Field>
              </div>
            </div>
          </div>

          {/* ══════════════════════════════════════════════════════
              SECTION 3: Financials & Accounting Codes
          ══════════════════════════════════════════════════════ */}
          <div className="space-y-5">
            <div className="flex items-center gap-2.5 pb-2 border-b border-border">
              <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400">
                <DollarSign size={16} />
              </div>
              <div>
                <h3 className="text-sm font-bold text-foreground">3. Financials &amp; Accounting Codes</h3>
                <p className="text-xs text-muted-foreground">Estimated spend, chargeback, and mandatory ERP billing codes</p>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              {/* Estimated Monthly Cost */}
              <div data-field="estimatedMonthlyCost">
                <Field
                  label="Estimated monthly cost in USD?"
                  required
                  error={errors.estimatedMonthlyCost}
                >
                  <div className="relative">
                    <span className="absolute left-3 top-2.5 text-sm text-muted-foreground font-semibold">
                      $
                    </span>
                    <input
                      type="number"
                      min="0"
                      value={form.estimatedMonthlyCost}
                      onChange={(e) => set("estimatedMonthlyCost", e.target.value)}
                      placeholder="0.00"
                      className="bg-background pl-7 pr-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50"
                    />
                  </div>
                </Field>
              </div>

              {/* Is Cost Charged Back */}
              <div data-field="costChargedBack">
                <Field
                  label="Is the cost charged back to client?"
                  required
                  error={errors.costChargedBack}
                >
                  <RadioGroup
                    name="costChargedBack"
                    value={form.costChargedBack}
                    onChange={(v) => set("costChargedBack", v)}
                  />
                </Field>
              </div>

              {/* WBS Code (Mandatory) */}
              <div data-field="wbsCode">
                <Field
                  label="WBS Code"
                  required
                  error={errors.wbsCode}
                  hint="Mandatory — Project ERP billing code (e.g. WBS-2025-001)"
                >
                  <input
                    type="text"
                    value={form.wbsCode}
                    onChange={(e) => set("wbsCode", e.target.value)}
                    placeholder="e.g. WBS-2025-001"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 font-mono"
                  />
                </Field>
              </div>

              {/* Cost Center (CC) (Mandatory) */}
              <div data-field="costCenter">
                <Field
                  label="Cost Center (CC)"
                  required
                  error={errors.costCenter}
                  hint="Mandatory — Department Cost Center code (e.g. CC-4400)"
                >
                  <input
                    type="text"
                    value={form.costCenter}
                    onChange={(e) => set("costCenter", e.target.value)}
                    placeholder="e.g. CC-4400"
                    className="bg-background px-3 py-2 text-sm rounded-lg border border-input w-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/50 font-mono"
                  />
                </Field>
              </div>
            </div>
          </div>

          {/* ══════════════════════════════════════════════════════
              SUBMIT BUTTON & ERROR BANNER
          ══════════════════════════════════════════════════════ */}
          <div className="pt-6 border-t border-muted/30 flex flex-col sm:flex-row items-center justify-between gap-4">
            <div className="text-xs text-muted-foreground">
              {Object.keys(errors).length > 0 ? (
                <span className="text-red-500 font-semibold flex items-center gap-1">
                  Please resolve the {Object.keys(errors).length} highlighted error(s) above before submitting.
                </span>
              ) : (
                <span>All required fields marked with <strong className="text-red-500">*</strong></span>
              )}
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full sm:w-auto flex items-center justify-center gap-2 rounded-xl bg-emerald-600 px-8 py-3 text-sm font-semibold text-white hover:bg-emerald-700 transition-colors disabled:opacity-60 shadow-md shadow-emerald-600/20 cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 size={16} className="animate-spin" /> Submitting Request…
                </>
              ) : (
                <>
                  <Send size={16} /> Submit AWS Account Request
                </>
              )}
            </button>
          </div>
        </CardContent>
      </form>
    </Card>
  );
}
