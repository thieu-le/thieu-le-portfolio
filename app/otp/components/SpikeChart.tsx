// Item power spike curves: cumulative win chance along each build, from 0:00
// to the average game end, with a marker at each finished item. Server
// rendered SVG; native tooltips on markers. Method: docs/WPA.md.

import type { SpikeCurve } from "../lib/data";

export type SpikeSeries = {
  key: string;
  label: string;
  /** CSS color; omitted for the "all builds" reference line. */
  color?: string;
  curve: SpikeCurve;
  itemName: (id: number) => string;
};

const W = 640;
const H = 230;
const PAD = { top: 14, right: 16, bottom: 34, left: 50 };

/** 11.5 -> "11:30". Rounds to whole seconds first, so 10.999 is "11:00", not "10:60". */
export function fmtMinute(m: number): string {
  const seconds = Math.round(m * 60);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
const signed = (v: number) => `${v > 0 ? "+" : ""}${v.toFixed(1)}`;
const SLOT = ["1st", "2nd", "3rd"];

export default function SpikeChart({ series }: { series: SpikeSeries[] }) {
  const all = series.flatMap((s) => s.curve.points);
  const maxX = Math.max(25, Math.ceil(Math.max(...all.map(([x]) => x)) / 5) * 5);
  const ys = all.map(([, y]) => y);
  const lo = Math.floor(Math.min(46, ...ys) / 2) * 2;
  const hi = Math.ceil(Math.max(54, ...ys) / 2) * 2;
  const x = (m: number) => PAD.left + (m / maxX) * (W - PAD.left - PAD.right);
  const y = (v: number) => PAD.top + ((hi - v) / (hi - lo)) * (H - PAD.top - PAD.bottom);
  const yStep = hi - lo > 16 ? 4 : 2;
  const yTicks: number[] = [];
  for (let v = lo; v <= hi; v += yStep) yTicks.push(v);
  const xTicks: number[] = [];
  for (let m = 0; m <= maxX; m += 5) xTicks.push(m);

  return (
    <figure className="otp-spike-chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Win chance along each build, by game minute">
        {yTicks.map((v) => (
          <g key={`y${v}`}>
            <line x1={PAD.left} x2={W - PAD.right} y1={y(v)} y2={y(v)} className={v === 50 ? "otp-spike-even" : "otp-spike-grid"} />
            <text x={PAD.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="otp-spike-tick">{v}%</text>
          </g>
        ))}
        {xTicks.map((m) => (
          <text key={`x${m}`} x={x(m)} y={H - PAD.bottom + 22} textAnchor="middle" className="otp-spike-tick">{m}:00</text>
        ))}
        {series.map((s) => (
          <g key={s.key} style={s.color ? { color: s.color } : undefined} className={s.color ? undefined : "otp-spike-ref"}>
            <polyline
              points={s.curve.points.map(([px, py]) => `${x(px)},${y(py)}`).join(" ")}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeDasharray={s.color ? undefined : "5 4"}
              vectorEffect="non-scaling-stroke"
            />
            {s.curve.steps.map((step, i) => {
              const [px, py] = s.curve.points[i + 1];
              const name = s.itemName(step.item);
              return (
                <g key={step.slot}>
                  <circle cx={x(px)} cy={y(py)} r={4.5} fill="currentColor" className="otp-spike-dot" />
                  <circle cx={x(px)} cy={y(py)} r={12} fill="transparent">
                    <title>
                      {`${s.label}\n${SLOT[i]} item${s.color ? `: ${name}` : ""} at ${fmtMinute(step.minute)}\n` +
                        `Win chance ${py.toFixed(1)}%, then ${signed(step.wpa)}% WPA until the next item\n` +
                        `${step.wpGames.toLocaleString()} games`}
                    </title>
                  </circle>
                </g>
              );
            })}
          </g>
        ))}
      </svg>
      <figcaption className="otp-spike-legend">
        {series.map((s) => (
          <span key={s.key}>
            <svg width="22" height="8" aria-hidden>
              <line x1="1" x2="21" y1="4" y2="4" stroke={s.color ?? "var(--otp-muted)"} strokeWidth="2" strokeDasharray={s.color ? undefined : "5 4"} />
            </svg>
            {s.label}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}
