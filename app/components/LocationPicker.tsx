import { useEffect, useRef, useState } from "react";

/* eslint-disable @typescript-eslint/no-explicit-any -- the Maps JS API is loaded at runtime; we don't ship its typings. */
declare global {
  interface Window {
    google?: any;
    gm_authFailure?: () => void;
    __tfMapsReady?: () => void;
  }
}

// Bias search results towards Liverpool without restricting them.
const LIVERPOOL = { lat: 53.4084, lng: -2.9916 };

let mapsPromise: Promise<any> | null = null;
let authFailed = false;
const authListeners = new Set<() => void>();

function loadGoogleMaps(apiKey: string): Promise<any> {
  if (window.google?.maps?.importLibrary) return Promise.resolve(window.google.maps);
  mapsPromise ??= new Promise((resolve, reject) => {
    // Google calls this global when the key is invalid or not authorised for this site.
    window.gm_authFailure = () => {
      authFailed = true;
      authListeners.forEach((fn) => fn());
    };
    window.__tfMapsReady = () => resolve(window.google.maps);
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${encodeURIComponent(apiKey)}&v=weekly&loading=async&callback=__tfMapsReady`;
    script.async = true;
    script.onerror = () => {
      mapsPromise = null;
      reject(new Error("Google Maps failed to load"));
    };
    document.head.appendChild(script);
  });
  return mapsPromise;
}

/** "Place name, full address", without repeating the name when the address already starts with it. */
function formatPlace(name: string | null | undefined, address: string | null | undefined): string {
  const n = name?.trim() ?? "";
  const a = address?.trim() ?? "";
  if (!n) return a;
  if (!a || a.toLowerCase().startsWith(n.toLowerCase())) return a || n;
  return `${n}, ${a}`;
}

/** A dropdown row. `prediction` is set for Google results; OpenStreetMap results carry their text only. */
type Suggestion = { id: string; main: string; secondary: string; prediction?: any; coords?: { lat: number; lng: number } };

type PhotonFeature = {
  geometry?: { coordinates?: [number, number] };
  properties: {
    osm_type?: string;
    osm_id?: number;
    name?: string;
    housenumber?: string;
    street?: string;
    district?: string;
    city?: string;
    county?: string;
    postcode?: string;
    country?: string;
  };
};

/**
 * Keyless fallback: OpenStreetMap place search via Photon (photon.komoot.io),
 * which is built for search-as-you-type. Biased towards Liverpool.
 */
async function searchOpenStreetMap(query: string, signal: AbortSignal): Promise<Suggestion[]> {
  const url = `https://photon.komoot.io/api/?q=${encodeURIComponent(query)}&limit=5&lang=en&lat=${LIVERPOOL.lat}&lon=${LIVERPOOL.lng}`;
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Place search failed (${res.status})`);
  const { features } = (await res.json()) as { features: PhotonFeature[] };
  const seen = new Set<string>();
  const out: Suggestion[] = [];
  for (const { properties: p, geometry } of features) {
    const streetLine = [p.housenumber, p.street].filter(Boolean).join(" ");
    const main = p.name || streetLine;
    if (!main) continue;
    const secondary = [p.name ? streetLine : "", p.district, p.city || p.county, p.postcode, p.country]
      .filter((part, i, all) => part && part !== main && all.indexOf(part) === i)
      .join(", ");
    const key = `${main}|${secondary}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const c = geometry?.coordinates;
    out.push({ id: `${p.osm_type}${p.osm_id}` || key, main, secondary, coords: c ? { lat: c[1], lng: c[0] } : undefined });
  }
  return out;
}

type Props = {
  id: string;
  name: string;
  defaultValue?: string;
  placeholder?: string;
  /** Google Maps browser key. Without one, the picker is a text field with a live map preview. */
  apiKey?: string | null;
  inputClassName: string;
  /** Saved coordinates of `defaultValue`, if known. */
  defaultCoords?: { lat: number; lng: number } | null;
};

/**
 * Location field for events. With a Google Maps key: search places, click a
 * place (or anywhere) on the map, or drag the pin. The chosen place's name and
 * address are written into the plain-text `location` field, which the event
 * page already embeds as a map.
 */
export function LocationPicker({ id, name, defaultValue = "", placeholder = "", apiKey, inputClassName, defaultCoords = null }: Props) {
  const [value, setValue] = useState(defaultValue);
  // Coordinates of the picked place, submitted as location_lat/location_lng (used
  // for check-in). Cleared when the text is edited by hand, since they'd no longer match.
  const [coords, setCoords] = useState<{ lat: number; lng: number } | null>(defaultCoords);
  const [previewQuery, setPreviewQuery] = useState(defaultValue || placeholder);
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [open, setOpen] = useState(false);
  // Only what the user has typed triggers a search — not focusing or picking a place.
  const [searchText, setSearchText] = useState("");
  const [mapsError, setMapsError] = useState<string | null>(null);
  const [mapsReady, setMapsReady] = useState(false);
  const [resolving, setResolving] = useState(false);

  const mapDivRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const geocoderRef = useRef<any>(null);
  const placesRef = useRef<any>(null);
  const sessionTokenRef = useRef<any>(null);
  const queryIdRef = useRef(0);

  const interactive = !!apiKey && !mapsError;

  // Keyless fallback: keep the embedded preview in step with what's typed (debounced).
  useEffect(() => {
    if (interactive) return;
    const t = setTimeout(() => setPreviewQuery(value.trim() || placeholder), 600);
    return () => clearTimeout(t);
  }, [value, placeholder, interactive]);

  function placePin(latLng: any, zoom = true) {
    const map = mapRef.current;
    if (!map) return;
    markerRef.current.setPosition(latLng);
    markerRef.current.setVisible(true);
    map.panTo(latLng);
    if (zoom && map.getZoom() < 15) map.setZoom(16);
  }

  async function choosePlace(place: any) {
    await place.fetchFields({ fields: ["displayName", "formattedAddress", "location"] });
    setValue(formatPlace(place.displayName, place.formattedAddress));
    if (place.location) {
      placePin(place.location);
      setCoords({ lat: place.location.lat(), lng: place.location.lng() });
    }
    sessionTokenRef.current = null; // a selection ends the billing session
  }

  async function reverseGeocode(latLng: any) {
    setCoords({ lat: latLng.lat(), lng: latLng.lng() });
    setResolving(true);
    try {
      const { results } = await geocoderRef.current.geocode({ location: latLng });
      setValue(results?.[0]?.formatted_address ?? `${latLng.lat().toFixed(5)}, ${latLng.lng().toFixed(5)}`);
    } catch {
      setValue(`${latLng.lat().toFixed(5)}, ${latLng.lng().toFixed(5)}`);
    } finally {
      setResolving(false);
    }
  }

  // Load Google Maps and set up the interactive map.
  useEffect(() => {
    if (!apiKey) return;
    let cancelled = false;
    const onAuthFail = () => setMapsError("Google Maps rejected the API key, so search uses OpenStreetMap instead.");
    if (authFailed) return onAuthFail();
    authListeners.add(onAuthFail);

    (async () => {
      try {
        const maps = await loadGoogleMaps(apiKey);
        const [{ Map }, { Marker }, places, { Geocoder }] = await Promise.all([
          maps.importLibrary("maps"),
          maps.importLibrary("marker"),
          maps.importLibrary("places"),
          maps.importLibrary("geocoding"),
        ]);
        if (cancelled || !mapDivRef.current) return;
        placesRef.current = places;
        geocoderRef.current = new Geocoder();
        const map = new Map(mapDivRef.current, {
          center: LIVERPOOL,
          zoom: 12,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          clickableIcons: true,
        });
        mapRef.current = map;
        const marker = new Marker({ map, draggable: true, visible: false });
        markerRef.current = marker;

        marker.addListener("dragend", () => reverseGeocode(marker.getPosition()));
        map.addListener("click", (e: any) => {
          if (e.placeId) {
            e.stop(); // suppress Google's own info window
            placePin(e.latLng, false);
            setResolving(true);
            choosePlace(new places.Place({ id: e.placeId })).finally(() => setResolving(false));
          } else if (e.latLng) {
            placePin(e.latLng, false);
            reverseGeocode(e.latLng);
          }
        });

        // Centre on the current (or default) location.
        const initial = (defaultValue || placeholder).trim();
        if (initial) {
          geocoderRef.current
            .geocode({ address: initial, region: "gb" })
            .then(({ results }: any) => {
              const loc = results?.[0]?.geometry?.location;
              if (loc && !cancelled) placePin(loc);
            })
            .catch(() => {});
        }
        setMapsReady(true);
      } catch (err) {
        console.error(err);
        if (!cancelled) setMapsError("Google Maps couldn't be loaded, so search uses OpenStreetMap instead.");
      }
    })();

    return () => {
      cancelled = true;
      authListeners.delete(onAuthFail);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- set up once per key
  }, [apiKey]);

  // Place search suggestions as the user types.
  useEffect(() => {
    if (!mapsReady) return;
    const input = searchText.trim();
    if (input.length < 2) {
      setSuggestions([]);
      return;
    }
    const queryId = ++queryIdRef.current;
    const t = setTimeout(async () => {
      const places = placesRef.current;
      sessionTokenRef.current ??= new places.AutocompleteSessionToken();
      try {
        const { suggestions: raw } = await places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input,
          sessionToken: sessionTokenRef.current,
          locationBias: { center: mapRef.current?.getCenter() ?? LIVERPOOL, radius: 50_000 },
        });
        if (queryId !== queryIdRef.current) return;
        setSuggestions(
          raw
            .filter((s: any) => s.placePrediction)
            .slice(0, 5)
            .map((s: any) => ({
              id: s.placePrediction.placeId,
              main: s.placePrediction.mainText?.text ?? s.placePrediction.text.text,
              secondary: s.placePrediction.secondaryText?.text ?? "",
              prediction: s.placePrediction,
            }))
        );
        setActiveIndex(-1);
      } catch (err) {
        console.error(err);
      }
    }, 250);
    return () => clearTimeout(t);
  }, [searchText, mapsReady]);

  // No Google key (or it failed): suggest places from OpenStreetMap instead.
  useEffect(() => {
    if (interactive) return;
    const input = searchText.trim();
    if (input.length < 3) {
      setSuggestions([]);
      return;
    }
    const controller = new AbortController();
    const t = setTimeout(() => {
      searchOpenStreetMap(input, controller.signal)
        .then((results) => {
          setSuggestions(results);
          setActiveIndex(-1);
        })
        .catch((err) => {
          if (err.name !== "AbortError") console.error(err);
        });
    }, 300);
    return () => {
      clearTimeout(t);
      controller.abort();
    };
  }, [searchText, interactive]);

  function select(s: Suggestion) {
    setOpen(false);
    setSuggestions([]);
    setSearchText("");
    const text = formatPlace(s.main, s.secondary);
    setValue(text);
    if (!s.prediction) {
      setPreviewQuery(text);
      setCoords(s.coords ?? null);
      return;
    }
    setResolving(true);
    choosePlace(s.prediction.toPlace()).finally(() => setResolving(false));
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (!open || suggestions.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % suggestions.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((i) => (i <= 0 ? suggestions.length - 1 : i - 1));
    } else if (e.key === "Enter" && activeIndex >= 0) {
      e.preventDefault(); // pick the place instead of submitting the form
      select(suggestions[activeIndex]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  const showList = open && suggestions.length > 0;

  return (
    <div>
      {coords && (
        <>
          <input type="hidden" name={`${name}_lat`} value={coords.lat} />
          <input type="hidden" name={`${name}_lng`} value={coords.lng} />
        </>
      )}
      <div className="relative">
        <input
          id={id}
          name={name}
          type="text"
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          role="combobox"
          aria-expanded={showList}
          aria-controls={`${id}-suggestions`}
          aria-activedescendant={showList && activeIndex >= 0 ? `${id}-opt-${activeIndex}` : undefined}
          onChange={(e) => {
            setValue(e.target.value);
            setCoords(null);
            setSearchText(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={onKeyDown}
          className={`${inputClassName} pl-10`}
        />
        <svg
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 w-[18px] h-[18px] text-neutral-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="7" />
            <path strokeLinecap="round" d="M20 20l-3.5-3.5" />
          </svg>
        {showList && (
          <ul
            id={`${id}-suggestions`}
            role="listbox"
            className="absolute z-20 mt-1 w-full overflow-hidden rounded-xl border border-neutral-200 dark:border-neutral-600 bg-white dark:bg-neutral-800 shadow-lg"
          >
            {suggestions.map((s, i) => (
              <li
                key={s.id}
                id={`${id}-opt-${i}`}
                role="option"
                aria-selected={i === activeIndex}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => select(s)}
                className={`cursor-pointer px-3 py-2.5 ${i === activeIndex ? "bg-[#f56772]/10" : "hover:bg-neutral-100 dark:hover:bg-neutral-700"}`}
              >
                <span className="block text-[15px] font-medium text-neutral-900 dark:text-white">{s.main}</span>
                {s.secondary && <span className="block text-[13px] text-neutral-500 dark:text-neutral-400">{s.secondary}</span>}
              </li>
            ))}
            <li className="px-3 py-1.5 text-right text-[11px] text-neutral-400" aria-hidden="true">
              {interactive ? "Powered by Google" : "© OpenStreetMap contributors"}
            </li>
          </ul>
        )}
      </div>

      <div className="relative mt-2 rounded-xl overflow-hidden border border-neutral-200 dark:border-neutral-600 aspect-[16/9] max-h-[280px] w-full bg-neutral-200/80 dark:bg-neutral-700/60">
        {interactive ? (
          <div ref={mapDivRef} className="absolute inset-0" />
        ) : (
          previewQuery && (
            <iframe
              title="Location preview"
              src={`https://www.google.com/maps?q=${encodeURIComponent(previewQuery)}&output=embed`}
              className="absolute inset-0 w-full h-full border-0"
              loading="lazy"
              referrerPolicy="no-referrer-when-downgrade"
            />
          )
        )}
        {resolving && (
          <span className="absolute top-2 left-2 rounded-full bg-white/90 dark:bg-neutral-900/90 px-2.5 py-1 text-[12px] text-neutral-600 dark:text-neutral-300 shadow-sm">
            Finding address…
          </span>
        )}
      </div>
      <p className="mt-1.5 text-[13px] text-neutral-500 dark:text-neutral-400">
        {mapsError
          ? mapsError
          : interactive
            ? "Search for a place, tap one on the map, or drag the pin. You can still edit the text afterwards."
            : "Start typing to search for a place. The map shows what players will see."}
      </p>
    </div>
  );
}
