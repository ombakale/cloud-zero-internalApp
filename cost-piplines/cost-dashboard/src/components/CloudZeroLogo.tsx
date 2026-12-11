import React from "react";

interface CloudZeroLogoProps {
  size?: "sm" | "md" | "lg";
  variant?: "auto" | "light" | "dark";
  showTag?: boolean;
}

export function CloudZeroLogo({
  size = "md",
  variant = "auto",
}: CloudZeroLogoProps) {
  const iconDims =
    size === "sm" ? "h-8 w-8" : size === "lg" ? "h-10 w-10" : "h-9 w-9";
  const textSize =
    size === "sm" ? "text-base" : size === "lg" ? "text-xl" : "text-lg";

  const cloudColor =
    variant === "light"
      ? "text-white"
      : variant === "dark"
      ? "text-[#121118]"
      : "text-foreground";

  return (
    <div className="inline-flex items-center gap-2.5 select-none">
      {/* Sleek Geometric CloudZero Crest */}
      <div
        className={`${iconDims} relative shrink-0 rounded-xl overflow-hidden shadow-[0_6px_18px_rgba(79,70,229,0.28)] ring-1 ring-black/10 obscura-aura flex items-center justify-center`}
      >
        <svg viewBox="0 0 32 32" fill="none" className="w-5 h-5">
          {/* Interlocking geometric cloud-prism waves */}
          <path
            d="M8.5 18.5C8.5 14.3579 11.8579 11 16 11C19.3137 11 22.1268 13.1492 23.1246 16.125"
            stroke="white"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <path
            d="M23.5 15.5C23.5 19.6421 20.1421 23 16 23C12.6863 23 9.8732 20.8508 8.8754 17.875"
            stroke="white"
            strokeOpacity="0.6"
            strokeWidth="2.4"
            strokeLinecap="round"
          />
          <circle cx="16" cy="17" r="2.2" fill="white" />
        </svg>
      </div>

      {/* Editorial Wordmark */}
      <span
        className={`${textSize} font-display font-bold tracking-[-0.035em] leading-none ${cloudColor}`}
      >
        CloudZero
      </span>
    </div>
  );
}
