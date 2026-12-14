"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";

// #region motion
export const OPEN_MS = 630;
export const CLOSE_MS = 370;
export const LAUNCH_MS = 450;
export const FLIGHT_MS = 1200;
export const LIFT_PX = 5;

export const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
export const seg = (p: number, a: number, b: number) =>
  clamp01((p - a) / (b - a));
export const easeOut = (t: number) => 1 - (1 - t) ** 3;
export const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

export function drawerAt(p: number, shift: number) {
  return {
    reveal: easeInOut(seg(p, 0.2, 0.45)),
    rise: easeOut(seg(p, 0.38, 1)),
    front:
      -LIFT_PX * Math.sin(Math.PI * seg(p, 0, 0.24)) +
      shift * easeOut(seg(p, 0.2, 1)),
    pull: seg(p, 0.25, 0.6),
  };
}

export type Flight = {
  from: [number, number];
  bend: [number, number];
  land: [number, number];
  rest: number;
};

export const FLIGHTS: Flight[] = [
  { from: [0.1, -0.55], bend: [0.38, 0.02], land: [0.63, 0.44], rest: -7 },
  { from: [-0.22, 0.46], bend: [0.18, 0.64], land: [0.45, 0.84], rest: 3 },
  { from: [-0.24, 0.02], bend: [0.04, 0.34], land: [0.2, 0.6], rest: -15 },
  { from: [0.34, -0.6], bend: [0.7, 0.16], land: [0.85, 0.72], rest: 11 },
  { from: [-0.2, -0.3], bend: [0.12, 0.12], land: [0.32, 0.36], rest: -21 },
];

export function poseAt(f: Flight, t: number, w: number, h: number) {
  t = clamp01(t);
  const s = 1 - (1 - t) ** 2;
  const u = 1 - s;
  const bx = u * u * f.from[0] + 2 * u * s * f.bend[0] + s * s * f.land[0];
  const by = u * u * f.from[1] + 2 * u * s * f.bend[1] + s * s * f.land[1];
  const dx = 2 * u * (f.bend[0] - f.from[0]) + 2 * s * (f.land[0] - f.bend[0]);
  const dy = 2 * u * (f.bend[1] - f.from[1]) + 2 * s * (f.land[1] - f.bend[1]);
  const heading = Math.max(
    -26,
    Math.min(26, ((Math.atan2(dy * h, dx * w) * 180) / Math.PI) * 0.55)
  );
  const settle = seg(t, 0.7, 1) ** 2 * (3 - 2 * seg(t, 0.7, 1));
  const alt = (1 - t) ** 1.4;
  const x = bx * w;
  const y = by * h + Math.sin(t * Math.PI * 3) * (1 - t) * 0.012 * h;
  return {
    x,
    y,
    rot: heading * (1 - settle) + f.rest * settle,
    alt,
    scale: (1 + 0.14 * alt) / 1.14,
    sx: x - alt * 0.06 * w - 0.012 * w,
    sy: y + alt * 0.42 * h + 0.045 * h,
    shadow: (0.24 + 0.26 * (1 - alt)) * seg(t, 0, 0.15),
  };
}
// #endregion

function contours() {
  const out: string[] = [];
  const peaks = [
    [180, 120, 0.4],
    [640, 300, 1.7],
    [1060, 90, 2.9],
  ];
  for (const [cx, cy, ph] of peaks) {
    for (let k = 0; k < 9; k++) {
      const r0 = 26 + k * 30;
      let d = "";
      const n = 48;
      for (let i = 0; i <= n; i++) {
        const a = (i / n) * Math.PI * 2;
        const r =
          r0 *
          (1 +
            0.16 * Math.sin(3 * a + ph + k * 0.21) +
            0.07 * Math.sin(5 * a - ph * 2 + k * 0.4));
        const x = cx + Math.cos(a) * r * 1.35;
        const y = cy + Math.sin(a) * r * 0.8;
        d += (i ? "L" : "M") + x.toFixed(1) + " " + y.toFixed(1);
      }
      out.push(d + "Z");
    }
  }
  return out;
}
const CONTOURS = contours();

const PLANE_TOP = "M0 4L200 50L58 55Z";
const PLANE_LOW = "M24 96L200 50L50 80Z";
const PLANE_KEEL = "M58 55L200 50L50 80Z";
const PLANE_ALL = "M0 4L200 50L24 96L50 80L58 55Z";
const MARK = "M4 58L116 8L58 92L50 64Z";

const CSS =
  ".ppd-root{--ppd-face:color-mix(in oklab,var(--color-background) 84%,#a8957b);--ppd-desk:color-mix(in oklab,var(--color-background) 93%,#c9b99d);--ppd-hi:color-mix(in oklab,var(--ppd-face) 55%,white);--ppd-lo:color-mix(in oklab,var(--ppd-face) 72%,black);--ppd-ink:var(--color-foreground);--ppd-muted:var(--color-muted-foreground);--ppd-accent:color-mix(in oklab,#b4462f 82%,var(--color-foreground));--ppd-gutter:24px;position:relative;isolation:isolate;overflow:hidden;width:100%;display:flex;flex-direction:column;background:var(--ppd-face);color:var(--ppd-ink)}" +
  ".ppd-root *{box-sizing:border-box}" +
  ".ppd-root img,.ppd-root svg{max-width:none}" +
  ".ppd-desk{position:relative;flex:none;background:var(--ppd-desk)}" +
  ".ppd-box{position:absolute;left:0;right:0;top:0;height:calc(100% + 64px);overflow:hidden;background:linear-gradient(#6a4d37,#86654a 40%,#9a7657);z-index:1}" +
  ".ppd-floor{position:absolute;inset:0}" +
  ".ppd-floor>img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:50% 22%;max-width:none;-webkit-mask-image:linear-gradient(transparent,#000 22%);mask-image:linear-gradient(transparent,#000 22%);user-select:none;pointer-events:none}" +
  ".ppd-wall{position:absolute;top:0;bottom:0;width:7%;pointer-events:none}" +
  ".ppd-shade{position:absolute;inset:0;pointer-events:none;background:linear-gradient(rgba(30,18,8,.5),rgba(30,18,8,0) 22%),linear-gradient(0deg,rgba(30,18,8,.28),rgba(30,18,8,0) 64px)}" +
  ".ppd-plane,.ppd-shadow{position:absolute;left:0;top:0;pointer-events:none;transform-origin:50% 50%;opacity:0}" +
  ".ppd-shadow{filter:blur(3px)}" +
  ".ppd-front{position:relative;z-index:2;flex:1;display:flex;flex-direction:column;background:var(--ppd-face);padding-bottom:clamp(20px,3.2vw,48px)}" +
  ".ppd-lip{position:absolute;left:0;right:0;top:-1px;height:3px;background:linear-gradient(90deg,transparent,var(--ppd-lo) 12%,var(--ppd-lo) 88%,transparent);box-shadow:0 1px 0 var(--ppd-hi)}" +
  ".ppd-handle{position:relative;display:block;margin:clamp(14px,2.1vw,26px) auto 0;width:clamp(96px,13vw,220px);height:clamp(26px,3.1vw,52px);border:0;padding:0;border-radius:999px;background:none;cursor:pointer;-webkit-tap-highlight-color:transparent}" +
  ".ppd-handle:focus-visible{outline:2px solid var(--ppd-ink);outline-offset:4px}" +
  ".ppd-skin{position:absolute;inset:0;border-radius:inherit}" +
  ".ppd-recess{background:linear-gradient(90deg,#4f4236,#7d6b58 50%,#4f4236);box-shadow:inset 0 3px 6px rgba(0,0,0,.45),0 1px 0 var(--ppd-hi)}" +
  ".ppd-pull{background:linear-gradient(#f5e9d3,#e8d6b6);box-shadow:inset 0 -2px 0 rgba(120,90,55,.35),0 4px 8px -2px rgba(60,40,20,.35);display:flex;align-items:center;justify-content:flex-end;padding-right:9%}" +
  ".ppd-pull svg{width:18%;height:auto;opacity:.5}" +
  ".ppd-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));column-gap:24px;row-gap:36px;padding:0 var(--ppd-gutter);margin-top:clamp(32px,4.4vw,72px)}" +
  ".ppd-brand{grid-column:1/-1}" +
  "@media (min-width:768px){.ppd-root{--ppd-gutter:clamp(20px,14vw,260px)}.ppd-grid{grid-template-columns:1.8fr 1fr 1fr .8fr}.ppd-brand{grid-column:auto}}" +
  ".ppd-copy{margin:0;font-size:11px;line-height:16px;letter-spacing:.08em;text-transform:uppercase;font-weight:600;color:var(--ppd-accent)}" +
  ".ppd-tag{margin:14px 0 0;font-size:13px;line-height:18px;color:var(--ppd-muted);white-space:pre-line}" +
  ".ppd-col h3{margin:0;font-size:14px;line-height:20px;font-weight:500;color:var(--ppd-ink)}" +
  ".ppd-col ul{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:4px}" +
  ".ppd-col a{display:inline-block;font-size:13px;line-height:20px;color:var(--ppd-muted);text-decoration:none;transition:color .2s}" +
  ".ppd-col a:hover{color:var(--ppd-ink)}" +
  ".ppd-col a:focus-visible{outline:2px solid var(--ppd-ink);outline-offset:2px;border-radius:2px}" +
  ".ppd-word{display:block;width:100%;height:auto;margin-top:auto;padding:clamp(40px,6vw,96px) var(--ppd-gutter) 0}" +
  "@media (prefers-reduced-motion:reduce){.ppd-col a{transition:none}}";

export interface FooterLink {
  label: string;
  href: string;
}

export interface FooterColumn {
  heading: string;
  links: readonly FooterLink[];
}

export interface PaperPlaneDrawerFooterProps {
  brand?: string;
  copyright?: string;
  tagline?: string;
  drawerImage?: string;
  columns?: readonly FooterColumn[];
  className?: string;
}

const DEFAULT_COLUMNS: readonly FooterColumn[] = [
  {
    heading: "Product",
    links: [
      { label: "Home", href: "/" },
      { label: "Open Inbox", href: "/inbox" },
      { label: "Create account", href: "/signup" },
    ],
  },
  {
    heading: "Account",
    links: [
      { label: "Sign in", href: "/login" },
      { label: "Settings", href: "/settings" },
    ],
  },
  {
    heading: "Legal",
    links: [
      { label: "Privacy Policy", href: "/privacy" },
      { label: "Terms of Service", href: "/terms" },
      { label: "Legal Index", href: "/legal" },
    ],
  },
];

export function PaperPlaneDrawerFooter({
  brand = "Mailox",
  copyright = "© 2026 Mailox",
  tagline = "Every important message,\nright where it belongs.",
  drawerImage = "/images/drawer.jpg",
  columns = DEFAULT_COLUMNS,
  className = "",
}: PaperPlaneDrawerFooterProps) {
  const uid = useId().replace(/:/g, "");
  const pressFilterId = `ppd-press-${uid}`;
  const grainFilterId = `ppd-grain-${uid}`;

  const rootRef = useRef<HTMLElement | null>(null);
  const deskRef = useRef<HTMLDivElement | null>(null);
  const floorRef = useRef<HTMLDivElement | null>(null);
  const frontRef = useRef<HTMLDivElement | null>(null);
  const pullRef = useRef<HTMLSpanElement | null>(null);
  const planeRefs = useRef<(SVGSVGElement | null)[]>([]);
  const shadowRefs = useRef<(SVGSVGElement | null)[]>([]);

  const [isOpen, setIsOpen] = useState(false);

  const stateRef = useRef({
    target: 0,
    progress: 0,
    hover: false,
    pinned: false,
    reducedMotion: false,
    width: 1200,
    height: 480,
    flightStart: null as number | null,
    lastTime: 0,
  });

  useEffect(() => {
    const state = stateRef.current;

    if (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function"
    ) {
      const mql = window.matchMedia("(prefers-reduced-motion: reduce)");
      state.reducedMotion = mql.matches;
      const onChange = (event: MediaQueryListEvent) => {
        state.reducedMotion = event.matches;
      };
      mql.addEventListener?.("change", onChange);

      let ro: ResizeObserver | null = null;
      const rootEl = rootRef.current;
      if (rootEl) {
        const updateSize = () => {
          state.width = rootEl.clientWidth || 1200;
          state.height = rootEl.clientHeight || 480;
        };
        updateSize();
        if (typeof ResizeObserver !== "undefined") {
          ro = new ResizeObserver(updateSize);
          ro.observe(rootEl);
        }
      }

      let rafId = 0;

      const renderFrame = (now: number) => {
        const dt = state.lastTime ? Math.min(48, now - state.lastTime) : 16;
        state.lastTime = now;

        const target = state.target;
        if (state.reducedMotion) {
          state.progress = target;
        } else if (state.progress !== target) {
          const duration = target > state.progress ? OPEN_MS : CLOSE_MS;
          const step = dt / duration;
          state.progress =
            target > state.progress
              ? Math.min(target, state.progress + step)
              : Math.max(target, state.progress - step);
        }

        const shift = Math.round(
          Math.min(260, Math.max(150, state.width * 0.2))
        );
        const d = drawerAt(state.progress, shift);

        if (deskRef.current) {
          deskRef.current.style.height = `${Math.max(0, d.front).toFixed(2)}px`;
        }
        if (floorRef.current) {
          floorRef.current.style.opacity = `${d.reveal.toFixed(3)}`;
          floorRef.current.style.transform = `translate3d(0, ${((1 - d.rise) * 20).toFixed(2)}px, 0)`;
        }
        if (frontRef.current) {
          const liftOnly = Math.min(0, d.front);
          frontRef.current.style.transform = `translate3d(0, ${liftOnly.toFixed(2)}px, 0)`;
        }
        if (pullRef.current) {
          pullRef.current.style.transform = `translate3d(0, ${(d.pull * 3).toFixed(2)}px, 0)`;
        }

        const flightStart = state.flightStart;
        if (flightStart !== null) {
          const elapsed = now - flightStart;
          const w = state.width || 1200;
          const h = Math.max(state.height, 360);
          const planeW = Math.min(112, Math.max(54, w * 0.075));
          const planeH = planeW * 0.5;

          for (let i = 0; i < FLIGHTS.length; i++) {
            const delay = i * 90;
            const rawT = state.reducedMotion
              ? 1
              : (elapsed - delay) / FLIGHT_MS;
            const planeEl = planeRefs.current[i];
            const shadowEl = shadowRefs.current[i];
            if (!planeEl || !shadowEl) continue;

            if (rawT <= 0) {
              planeEl.style.opacity = "0";
              shadowEl.style.opacity = "0";
              continue;
            }

            const p = poseAt(FLIGHTS[i], rawT, w, h);
            const opacity =
              state.progress > 0.05 || state.pinned
                ? clamp01(seg(rawT, 0, 0.12))
                : clamp01(1 - (1 - state.progress) * 1.4);

            planeEl.style.width = `${planeW}px`;
            planeEl.style.height = `${planeH}px`;
            planeEl.style.opacity = `${opacity.toFixed(3)}`;
            planeEl.style.transform = `translate3d(${(p.x - planeW / 2).toFixed(1)}px, ${(p.y - planeH / 2).toFixed(1)}px, 0) rotate(${p.rot.toFixed(2)}deg) scale(${p.scale.toFixed(3)})`;

            shadowEl.style.width = `${planeW}px`;
            shadowEl.style.height = `${planeH}px`;
            shadowEl.style.opacity = `${(p.shadow * opacity).toFixed(3)}`;
            shadowEl.style.transform = `translate3d(${(p.sx - planeW / 2).toFixed(1)}px, ${(p.sy - planeH / 2).toFixed(1)}px, 0) rotate(${p.rot.toFixed(2)}deg) scale(${(p.scale * (0.94 - p.alt * 0.12)).toFixed(3)})`;
          }
        }

        const flightSettled =
          flightStart === null ||
          state.reducedMotion ||
          now - flightStart > FLIGHT_MS + FLIGHTS.length * 90;

        if (state.progress !== state.target || !flightSettled) {
          rafId = window.requestAnimationFrame(renderFrame);
        } else {
          rafId = 0;
        }
      };

      const startLoop = () => {
        if (!rafId) {
          state.lastTime = performance.now();
          rafId = window.requestAnimationFrame(renderFrame);
        }
      };

      // Expose starter on root element dataset/custom event for pointer/click handlers
      const el = rootRef.current;
      const onTrigger = () => {
        startLoop();
      };
      el?.addEventListener("ppd-animate", onTrigger);
      startLoop();

      return () => {
        mql.removeEventListener?.("change", onChange);
        ro?.disconnect();
        el?.removeEventListener("ppd-animate", onTrigger);
        if (rafId) {
          window.cancelAnimationFrame(rafId);
        }
      };
    }

    return undefined;
  }, []);

  function triggerAnimation() {
    rootRef.current?.dispatchEvent(new CustomEvent("ppd-animate"));
  }

  function launchPlanesIfReady() {
    const state = stateRef.current;
    if (state.flightStart === null) {
      state.flightStart =
        typeof performance !== "undefined" ? performance.now() + LAUNCH_MS : 0;
    }
  }

  function handleHandleClick() {
    const state = stateRef.current;
    const nextPinned = !state.pinned;
    state.pinned = nextPinned;
    state.target = nextPinned ? 1 : state.hover ? 0.34 : 0;
    setIsOpen(nextPinned);
    if (nextPinned) {
      state.flightStart =
        typeof performance !== "undefined" ? performance.now() + 120 : 0;
    }
    triggerAnimation();
  }

  function handleHandleEnter() {
    const state = stateRef.current;
    state.hover = true;
    if (!state.pinned) {
      state.target = 0.28;
      triggerAnimation();
    }
  }

  function handleHandleLeave() {
    const state = stateRef.current;
    state.hover = false;
    if (!state.pinned) {
      state.target = 0;
      triggerAnimation();
    }
  }

  function handleDeskEnter() {
    const state = stateRef.current;
    if (!state.pinned) {
      launchPlanesIfReady();
    }
  }

  return (
    <footer
      ref={rootRef}
      className={`ppd-root ${className}`}
      onMouseEnter={handleDeskEnter}
    >
      <style dangerouslySetInnerHTML={{ __html: CSS }} />

      <svg
        width="0"
        height="0"
        aria-hidden="true"
        style={{ position: "absolute", pointerEvents: "none" }}
      >
        <defs>
          <filter
            id={pressFilterId}
            x="-5%"
            y="-10%"
            width="110%"
            height="120%"
          >
            <feOffset in="SourceAlpha" dx="0" dy="1.5" result="off" />
            <feGaussianBlur in="off" stdDeviation="1.4" result="blur" />
            <feComposite
              in="blur"
              in2="SourceAlpha"
              operator="arithmetic"
              k2="-1"
              k3="1"
              result="inner"
            />
            <feFlood floodColor="#1c140d" floodOpacity="0.34" result="shade" />
            <feComposite in="shade" in2="inner" operator="in" result="deboss" />
            <feOffset in="SourceAlpha" dx="0" dy="-1" result="hiOff" />
            <feComposite
              in="hiOff"
              in2="SourceAlpha"
              operator="out"
              result="hiEdge"
            />
            <feFlood
              floodColor="#ffffff"
              floodOpacity="0.45"
              result="hiColor"
            />
            <feComposite
              in="hiColor"
              in2="hiEdge"
              operator="in"
              result="highlight"
            />
            <feMerge>
              <feMergeNode in="SourceGraphic" />
              <feMergeNode in="deboss" />
              <feMergeNode in="highlight" />
            </feMerge>
          </filter>
          <filter id={grainFilterId}>
            <feTurbulence
              type="fractalNoise"
              baseFrequency="0.8"
              numOctaves="2"
              stitchTiles="stitch"
            />
            <feColorMatrix type="saturate" values="0" />
          </filter>
        </defs>
      </svg>

      {/* Drawer interior revealed above the drawer front */}
      <div ref={deskRef} className="ppd-desk" style={{ height: 0 }}>
        <div className="ppd-box">
          <div ref={floorRef} className="ppd-floor" style={{ opacity: 0 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={drawerImage} alt="" aria-hidden="true" />
            <svg
              viewBox="0 0 1200 360"
              preserveAspectRatio="xMidYMid slice"
              aria-hidden="true"
              style={{
                position: "absolute",
                inset: 0,
                width: "100%",
                height: "100%",
                opacity: 0.24,
                pointerEvents: "none",
              }}
            >
              {CONTOURS.map((d, idx) => (
                <path
                  key={idx}
                  d={d}
                  fill="none"
                  stroke="#f5e9d3"
                  strokeWidth="1"
                />
              ))}
            </svg>
          </div>
          <div
            className="ppd-wall"
            style={{
              left: 0,
              background:
                "linear-gradient(90deg, rgba(30,18,8,.42), transparent)",
            }}
          />
          <div
            className="ppd-wall"
            style={{
              right: 0,
              background:
                "linear-gradient(270deg, rgba(30,18,8,.42), transparent)",
            }}
          />
          <div className="ppd-shade" />
        </div>
      </div>

      {/* Drawer front */}
      <div ref={frontRef} className="ppd-front">
        <div className="ppd-lip" aria-hidden="true" />

        <button
          type="button"
          className="ppd-handle"
          aria-expanded={isOpen}
          aria-label={
            isOpen ? "Close paper plane drawer" : "Open paper plane drawer"
          }
          onClick={handleHandleClick}
          onMouseEnter={handleHandleEnter}
          onMouseLeave={handleHandleLeave}
        >
          <span className="ppd-skin ppd-recess" aria-hidden="true" />
          <span ref={pullRef} className="ppd-skin ppd-pull" aria-hidden="true">
            <svg viewBox="0 0 120 100" fill="none">
              <path d={MARK} fill="currentColor" />
            </svg>
          </span>
        </button>

        <div className="ppd-grid">
          <div className="ppd-brand">
            <p className="ppd-copy">{copyright}</p>
            <p className="ppd-tag">{tagline}</p>
          </div>

          <nav aria-label="Footer navigation" className="contents">
            {columns.map((col) => (
              <div key={col.heading} className="ppd-col">
                <h3>{col.heading}</h3>
                <ul>
                  {col.links.map((l) => (
                    <li key={`${col.heading}-${l.href}-${l.label}`}>
                      {l.href.startsWith("/") ? (
                        <Link href={l.href} prefetch={true}>
                          {l.label}
                        </Link>
                      ) : (
                        <a href={l.href} rel="noreferrer">
                          {l.label}
                        </a>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
        </div>

        <svg
          className="ppd-word"
          viewBox="0 0 1000 180"
          role="img"
          aria-label={brand}
        >
          <text
            x="0"
            y="148"
            fill="currentColor"
            fillOpacity="0.14"
            filter={`url(#${pressFilterId})`}
            style={{
              fontFamily: "var(--font-serif), Georgia, serif",
              fontSize: "168px",
              fontWeight: 600,
              letterSpacing: "-0.04em",
            }}
          >
            {brand}
          </text>
        </svg>
      </div>

      {/* Flying paper planes + shadows */}
      {FLIGHTS.map((_, idx) => (
        <svg
          key={`shadow-${idx}`}
          ref={(el) => {
            shadowRefs.current[idx] = el;
          }}
          className="ppd-shadow"
          viewBox="0 0 200 100"
          aria-hidden="true"
          style={{ zIndex: 3 }}
        >
          <path d={PLANE_ALL} fill="#1f1b16" fillOpacity="0.45" />
        </svg>
      ))}
      {FLIGHTS.map((_, idx) => (
        <svg
          key={`plane-${idx}`}
          ref={(el) => {
            planeRefs.current[idx] = el;
          }}
          className="ppd-plane"
          viewBox="0 0 200 100"
          aria-hidden="true"
          style={{ zIndex: 4 }}
        >
          <path d={PLANE_TOP} fill="#fdfbf7" />
          <path d={PLANE_LOW} fill="#efe9df" />
          <path d={PLANE_KEEL} fill="#d7cbb8" />
        </svg>
      ))}
    </footer>
  );
}

export default PaperPlaneDrawerFooter;
