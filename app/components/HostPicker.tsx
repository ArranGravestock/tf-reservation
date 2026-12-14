import { useMemo, useRef, useState } from "react";
import { DEFAULT_PROFILE_EMOJI } from "~/lib/emoji";

export type HostOption = {
  id: number;
  username: string;
  first_name: string | null;
  last_name: string | null;
  profile_emoji: string | null;
  is_admin: number;
  is_default_host: boolean;
};

type Props = {
  id: string;
  /** Submitted once per selected user. */
  name: string;
  /** Admins first — the order the server returns them in. */
  options: HostOption[];
  defaultSelectedIds?: number[];
};

function displayName(o: HostOption) {
  return [o.first_name, o.last_name].filter((p) => p?.trim()).join(" ") || o.username;
}

/**
 * Searchable multi-select of users for an event's hosts. Default hosts are
 * shown as fixed chips (they host every event); admins are listed first.
 */
export function HostPicker({ id, name, options, defaultSelectedIds = [] }: Props) {
  const [selected, setSelected] = useState<number[]>(defaultSelectedIds);
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const byId = useMemo(() => new Map(options.map((o) => [o.id, o])), [options]);
  const fixed = options.filter((o) => o.is_default_host);
  const chosen = selected.map((sid) => byId.get(sid)).filter((o): o is HostOption => !!o && !o.is_default_host);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    return options.filter(
      (o) =>
        !o.is_default_host &&
        !selected.includes(o.id) &&
        (!q || displayName(o).toLowerCase().includes(q) || o.username.toLowerCase().includes(q))
    );
  }, [options, selected, query]);

  function add(o: HostOption) {
    setSelected((s) => [...s, o.id]);
    setQuery("");
    setActiveIndex(0);
    inputRef.current?.focus();
  }

  function remove(uid: number) {
    setSelected((s) => s.filter((x) => x !== uid));
  }

  function scrollIntoView(i: number) {
    listRef.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (matches.length === 0) return;
      const next =
        e.key === "ArrowDown" ? (activeIndex + 1) % matches.length : (activeIndex - 1 + matches.length) % matches.length;
      setActiveIndex(next);
      scrollIntoView(next);
    } else if (e.key === "Enter") {
      // Never submit the form from the search box.
      e.preventDefault();
      if (open && matches[activeIndex]) add(matches[activeIndex]);
    } else if (e.key === "Backspace" && !query && chosen.length > 0) {
      remove(chosen[chosen.length - 1].id);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const firstMemberIndex = matches.findIndex((o) => !o.is_admin);
  const hasAdmins = matches.some((o) => o.is_admin);

  const chip = (o: HostOption, locked: boolean) => (
    <span
      key={o.id}
      className={`inline-flex items-center gap-1.5 rounded-full py-1 pl-1.5 text-[14px] ${
        locked
          ? "pr-3 bg-neutral-100 dark:bg-neutral-700/60 text-neutral-600 dark:text-neutral-300"
          : "pr-1 bg-[#f56772]/10 dark:bg-[#f56772]/20 text-neutral-900 dark:text-white"
      }`}
      title={locked ? "Default host — hosts every event" : undefined}
    >
      <span className="grid h-6 w-6 place-items-center rounded-full bg-white dark:bg-neutral-800 text-[13px] leading-none">
        {o.profile_emoji || DEFAULT_PROFILE_EMOJI}
      </span>
      {displayName(o)}
      {locked ? (
        <svg className="w-3.5 h-3.5 text-neutral-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2} aria-label="Default host">
          <rect x="5" y="11" width="14" height="9" rx="2" />
          <path d="M8 11V8a4 4 0 0 1 8 0v3" />
        </svg>
      ) : (
        <button
          type="button"
          onClick={() => remove(o.id)}
          aria-label={`Remove ${displayName(o)}`}
          className="grid h-6 w-6 place-items-center rounded-full text-neutral-500 hover:bg-[#f56772]/20 hover:text-neutral-900 dark:hover:text-white"
        >
          <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} aria-hidden="true">
            <path strokeLinecap="round" d="M6 6l12 12M18 6L6 18" />
          </svg>
        </button>
      )}
    </span>
  );

  return (
    <div className="relative">
      {chosen.map((o) => (
        <input key={o.id} type="hidden" name={name} value={o.id} />
      ))}
      <div
        className="flex flex-wrap items-center gap-1.5 rounded-xl border border-neutral-200 dark:border-neutral-600 bg-white dark:bg-neutral-700 px-2 py-1.5 focus-within:ring-2 focus-within:ring-[#f56772] cursor-text"
        onClick={() => inputRef.current?.focus()}
      >
        {fixed.map((o) => chip(o, true))}
        {chosen.map((o) => chip(o, false))}
        <input
          ref={inputRef}
          id={id}
          type="text"
          value={query}
          placeholder={chosen.length ? "Add another host…" : "Search users to add as hosts…"}
          autoComplete="off"
          role="combobox"
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && matches[activeIndex] ? `${id}-opt-${matches[activeIndex].id}` : undefined}
          onChange={(e) => {
            setQuery(e.target.value);
            setActiveIndex(0);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          className="min-w-[160px] flex-1 border-0 bg-transparent px-1.5 py-1 text-[15px] text-neutral-900 dark:text-white placeholder-neutral-400 focus:outline-none focus:ring-0"
        />
      </div>

      {open && (
        <ul
          ref={listRef}
          id={`${id}-list`}
          role="listbox"
          aria-multiselectable="true"
          className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-xl border border-neutral-200 dark:border-neutral-600 bg-white dark:bg-neutral-800 py-1 shadow-lg"
        >
          {matches.length === 0 && (
            <li className="px-3 py-2.5 text-[14px] text-neutral-500 dark:text-neutral-400">
              {query ? "No users match." : "Everyone's already a host."}
            </li>
          )}
          {matches.map((o, i) => (
            <li key={o.id} role="presentation">
              {i === 0 && hasAdmins && <GroupLabel>Admins</GroupLabel>}
              {i === firstMemberIndex && <GroupLabel>Members</GroupLabel>}
              <div
                id={`${id}-opt-${o.id}`}
                data-index={i}
                role="option"
                aria-selected={false}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIndex(i)}
                onClick={() => add(o)}
                className={`flex cursor-pointer items-center gap-2.5 px-3 py-2 ${i === activeIndex ? "bg-[#f56772]/10" : ""}`}
              >
                <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-neutral-100 dark:bg-neutral-700 text-[14px] leading-none">
                  {o.profile_emoji || DEFAULT_PROFILE_EMOJI}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[15px] text-neutral-900 dark:text-white">{displayName(o)}</span>
                  <span className="block truncate text-[12px] text-neutral-500 dark:text-neutral-400">@{o.username}</span>
                </span>
                {!!o.is_admin && (
                  <span className="ml-auto shrink-0 rounded-full bg-[#f56772]/10 px-2 py-0.5 text-[11px] font-medium text-[#e0475a] dark:text-[#f56772]">
                    Admin
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function GroupLabel({ children }: { children: string }) {
  return (
    <div className="px-3 pt-2 pb-1 text-[11px] font-semibold uppercase tracking-wider text-neutral-400" aria-hidden="true">
      {children}
    </div>
  );
}
