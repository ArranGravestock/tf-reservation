import { useId } from "react";
import { defaultSocialLabel, socialPlatform, type SocialLink, type SocialPlatform } from "~/lib/eventExtras";

export function PlatformIcon({ platform }: { platform: SocialPlatform }) {
  const gradientId = useId();
  const cls = "h-7 w-7 shrink-0";
  switch (platform) {
    case "facebook":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <path
            fill="#1877F2"
            d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07c0 6.02 4.39 11.01 10.13 11.93v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.69 4.53-4.69 1.31 0 2.68.24 2.68.24v2.96h-1.51c-1.49 0-1.95.93-1.95 1.89v2.26h3.32l-.53 3.49h-2.79v8.44C19.61 23.08 24 18.09 24 12.07Z"
          />
        </svg>
      );
    case "instagram":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <defs>
            <linearGradient id={gradientId} x1="0%" y1="100%" x2="100%" y2="0%">
              <stop offset="0%" stopColor="#FFDD55" />
              <stop offset="30%" stopColor="#FF543E" />
              <stop offset="65%" stopColor="#C837AB" />
              <stop offset="100%" stopColor="#5F5FEE" />
            </linearGradient>
          </defs>
          <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill={`url(#${gradientId})`} />
          <circle cx="12" cy="12" r="5" fill="none" stroke="#fff" strokeWidth="1.8" />
          <circle cx="17.4" cy="6.6" r="1.15" fill="#fff" />
        </svg>
      );
    case "youtube":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <rect x="1" y="4.5" width="22" height="15" rx="4.5" fill="#FF0000" />
          <path d="M10 8.6 16 12l-6 3.4z" fill="#fff" />
        </svg>
      );
    case "tiktok":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#000" />
          <path d="M13.2 5.5h2.1a3.6 3.6 0 0 0 3 3v2.1a5.7 5.7 0 0 1-3-.9v4.9a4.1 4.1 0 1 1-4.1-4.1v2.1a2 2 0 1 0 2 2z" fill="#fff" />
        </svg>
      );
    case "x":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#000" />
          <path d="M7 6.5h3l2.4 3.4 2.9-3.4h1.4l-3.7 4.4 4.3 6.1h-3l-2.6-3.7-3.2 3.7H7.1l4.1-4.7z" fill="#fff" />
        </svg>
      );
    case "strava":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#FC4C02" />
          <path d="M10.6 5 6.5 13h2.4l1.7-3.3 1.7 3.3h2.4zM14.7 13l-1.2 2.4-1.2-2.4h-1.8l3 5.8 3-5.8z" fill="#fff" />
        </svg>
      );
    case "whatsapp":
      return (
        <svg viewBox="0 0 24 24" className={cls} aria-hidden>
          <circle cx="12" cy="12" r="10.5" fill="#25D366" />
          <path d="M8.2 7.2c.3-.3.7-.3 1-.2l.9 2.1c.1.3 0 .6-.2.8l-.6.6a7 7 0 0 0 3.2 3.2l.6-.6c.2-.2.5-.3.8-.2l2.1.9c.3.1.4.6.2 1l-.6.9c-.4.5-1.1.7-1.7.5a10 10 0 0 1-6.3-6.3c-.2-.6 0-1.3.5-1.7z" fill="#fff" />
        </svg>
      );
    default:
      return (
        <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-neutral-100 dark:bg-neutral-700 text-neutral-500 dark:text-neutral-300">
          <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
            <path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
          </svg>
        </span>
      );
  }
}

/** Pill links to social profiles, with the platform's icon picked from the URL. */
export function SocialLinks({ links }: { links: SocialLink[] }) {
  if (links.length === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-2.5">
      {links.map((l) => {
        const platform = socialPlatform(l.url);
        return (
          <a
            key={l.url}
            href={l.url}
            target="_blank"
            rel="noopener noreferrer"
            title={platform === "link" ? l.url : platform[0].toUpperCase() + platform.slice(1)}
            className="inline-flex items-center gap-2 pl-1.5 pr-3.5 py-1.5 rounded-full bg-white dark:bg-neutral-800 border border-neutral-200/80 dark:border-neutral-700/60 shadow-sm hover:shadow-md hover:-translate-y-0.5 transition-all"
          >
            <PlatformIcon platform={platform} />
            <span className="text-[14px] font-medium text-neutral-700 dark:text-neutral-200">
              {l.label || defaultSocialLabel(l.url)}
            </span>
          </a>
        );
      })}
    </div>
  );
}
