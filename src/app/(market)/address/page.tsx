"use client";
import "leaflet/dist/leaflet.css";
import type { Map as LeafletMap } from "leaflet";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { forget, isInsideArea, type Pin, type SavedAddress } from "@/components/market/data";
import { safeNext, useAction, useLoad, useMarket } from "@/components/market/state";
import { Icon, Notice } from "@/components/market/ui";
import { api, read } from "@/lib/nijomart/client";

/** Chariali, the middle of Gogamukh. Only where the map opens, never a saved address. */
const CHARIALI: Pin = { lat: 27.43508, lng: 94.31567 };
const LABELS = ["Home", "Work", "Other"];

function PinMap({ start, onMove, back }: { start: Pin; onMove: (p: Pin | null) => void; back: string }) {
  const box = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const first = useRef(start);
  const locate = useAction();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let live = true;
    void import("leaflet").then(({ default: L }) => {
      if (!live || !box.current || map.current) return;
      const m = L.map(box.current, { zoomControl: false, attributionControl: false }).setView([first.current.lat, first.current.lng], 16);
      L.control.attribution({ prefix: false }).addTo(m);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap contributors</a>',
      }).addTo(m);
      m.on("movestart", () => onMove(null));
      m.on("moveend", () => {
        const c = m.getCenter();
        onMove({ lat: +c.lat.toFixed(6), lng: +c.lng.toFixed(6) });
      });
      map.current = m;
      setReady(true);
    });
    return () => {
      live = false;
      map.current?.remove();
      map.current = null;
    };
  }, [onMove]);
  return (
    <div className="nj-map">
      <div ref={box} role="application" aria-label="Map. Move it until the pin is on your house." />
      <svg className="nj-map-pin" viewBox="0 0 52 64" aria-hidden="true">
        <path d="M26 62S50 38 50 24A24 24 0 0 0 2 24c0 14 24 38 24 38z" fill="#E8436C" />
        <circle cx="26" cy="24" r="10" fill="#FFFFFF" />
      </svg>
      <Link className="nj-round" href={back} aria-label="Back">
        <Icon name="back" />
      </Link>
      <button
        type="button"
        className="nj-locate"
        disabled={!ready || locate.busy}
        onClick={() =>
          locate.run(async () => {
            const c = await new Promise<GeolocationCoordinates>((ok, fail) => {
              if (!navigator.geolocation) return fail(Error("Move the map by hand."));
              navigator.geolocation.getCurrentPosition((p) => ok(p.coords), () => fail(Error("Move the map by hand.")), {
                enableHighAccuracy: true,
                timeout: 12_000,
              });
            });
            map.current?.setView([c.latitude, c.longitude], 18, { animate: false });
          })
        }
      >
        {locate.busy ? "Finding you…" : locate.error || "Use my location"}
      </button>
    </div>
  );
}

function AddressForm() {
  const { user, place, setPlace } = useMarket();
  const params = useSearchParams();
  const router = useRouter();
  const next = safeNext(params.get("next"), "/account");
  const [editing, setEditing] = useState<SavedAddress | "new" | null>(null);
  const [pin, setPin] = useState<Pin | null>(null);
  const [label, setLabel] = useState("Home");
  const task = useAction();
  const rows = useLoad(user ? "addresses" + user.userId : "", () => read(api.GET("/customer/addresses")));
  const adding = editing !== null || rows.value?.length === 0;
  const edited = editing && editing !== "new" ? editing : null;
  const start = edited ? { lat: Number(edited.lat), lng: Number(edited.lng) } : CHARIALI;
  const [slowPin, settle] = useState<Pin | null>(null);
  useEffect(() => {
    if (!pin) return;
    const timer = setTimeout(() => settle(pin), 450);
    return () => clearTimeout(timer);
  }, [pin]);
  const current = pin && pin === slowPin ? pin : null;
  const area = useLoad(current ? JSON.stringify(current) : "", () => isInsideArea(current!));
  const allowed = !!current && area.value === true && !area.error;
  const onMove = useCallback((p: Pin | null) => setPin(p), []);

  function open(a: SavedAddress | "new") {
    task.setError("");
    setPin(a === "new" ? null : { lat: Number(a.lat), lng: Number(a.lng) });
    settle(null);
    setLabel(a === "new" ? "Home" : a.label);
    setEditing(a);
  }
  function use(a: { id: string; label: string; addressText: string; lat: number; lng: number }) {
    setPlace({ id: a.id, label: a.label, addressText: a.addressText, lat: Number(a.lat), lng: Number(a.lng) });
    forget();
    router.push(next);
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    void task.run(async () => {
      if (!allowed || !current) return;
      const body = {
        label,
        addressText: String(data.get("address") ?? "").trim(),
        landmark: String(data.get("landmark") ?? "").trim(),
        lat: current.lat,
        lng: current.lng,
        isDefault: edited?.isDefault || !rows.value?.length,
      };
      const { id } = await read(
        edited
          ? api.PUT("/customer/addresses/{id}", { params: { path: { id: edited.id } }, body })
          : api.POST("/customer/addresses", { body }),
      );
      use({ id, ...body });
    });
  }

  if (user === null)
    return (
      <main className="nj-main nj-wrap nj-narrow nj-section nj-stack">
        <h1>Log in to save your address</h1>
        <Link className="nj-btn" href={"/join?next=" + encodeURIComponent("/address?next=" + next)}>Join or log in</Link>
      </main>
    );
  if (!adding)
    return (
      <main className="nj-main nj-wrap nj-narrow nj-section nj-stack">
        <h1 style={{ fontSize: 30 }}>Where should we come?</h1>
        <Notice text={rows.error || task.error} retry={rows.refresh} />
        {!rows.value && !rows.error && <p role="status">Loading your addresses…</p>}
        {rows.value?.map((a) => (
          <section className="nj-panel" key={a.id}>
            <b>{a.label}</b>{place?.id === a.id && <span className="nj-soft"> (chosen)</span>}
            <p>{a.addressText}</p>
            {a.landmark && <p className="nj-soft nj-small">{a.landmark}</p>}
            <div className="nj-chips" style={{ marginTop: 10 }}>
              <button type="button" className="nj-chip" disabled={task.busy} onClick={() => void task.run(async () => {
                const inside = await isInsideArea({ lat: Number(a.lat), lng: Number(a.lng) });
                if (!inside) throw Error("This address is outside our delivery area. Choose another address or edit the pin.");
                use(a);
              })}>Deliver here</button>
              <button type="button" className="nj-chip" disabled={task.busy} onClick={() => open(a)}>Edit</button>
              <button
                type="button"
                className="nj-chip"
                disabled={task.busy}
                onClick={() => {
                  if (window.confirm("Delete this address?"))
                    void task.run(async () => {
                      await read(api.DELETE("/customer/addresses/{id}", { params: { path: { id: a.id } } }));
                      if (place?.id === a.id) setPlace(null);
                      rows.refresh();
                    });
                }}
              >
                Delete
              </button>
            </div>
          </section>
        ))}
        <button type="button" className="nj-btn" disabled={task.busy} onClick={() => open("new")}>Add a new address</button>
      </main>
    );
  return (
    <main className="nj-main nj-address">
      <PinMap key={edited?.id ?? "new"} start={start} onMove={onMove} back={next} />
      <form className="nj-sheet nj-wrap nj-stack" onSubmit={submit}>
        <h1>Where should we come?</h1>
        <p className="nj-soft">Move the map until the pin is on your house.</p>
        {pin && (!current || (area.value === undefined && !area.error)) && <p role="status">Checking delivery area…</p>}
        {current && area.error && <Notice text="We couldn’t check delivery here. Please try again." retry={area.refresh} />}
        {allowed && <p className="nj-good" role="status">Good news, we deliver here.</p>}
        {current && !area.error && area.value === false && <Notice text="We do not deliver to this spot yet." />}
        <div className="nj-chips" role="group" aria-label="Type of address">
          {LABELS.map((l) => (
            <button key={l} type="button" className="nj-chip" aria-pressed={label === l} onClick={() => setLabel(l)}>{l}</button>
          ))}
        </div>
        <label className="nj-field">
          House and street
          <input name="address" required minLength={5} maxLength={500} autoComplete="street-address" placeholder="House, street, area" defaultValue={edited?.addressText} />
        </label>
        <label className="nj-field">
          Landmark
          <input name="landmark" maxLength={120} placeholder="Something nearby" defaultValue={edited?.landmark} />
        </label>
        <Notice text={task.error} />
        <button className="nj-btn" disabled={task.busy || !allowed}>{task.busy ? "Saving…" : "Save address"}</button>
        {!!rows.value?.length && (
          <button type="button" className="nj-btn nj-btn-text" disabled={task.busy} onClick={() => setEditing(null)}>Cancel</button>
        )}
      </form>
    </main>
  );
}

export default function AddressPage() {
  return (
    <Suspense>
      <AddressForm />
    </Suspense>
  );
}
