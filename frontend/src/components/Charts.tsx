import type {
  BarChart,
  ChartTone,
  GroupedBarChart,
  MetricGridChart,
  ProgressListChart,
  ServiceChart,
  TimeSeriesChart,
} from '@hub/shared';
import { useEffect, useId, useMemo, useRef, useState, type RefObject } from 'react';

const TONE_VAR: Record<ChartTone, string> = {
  primary: 'var(--chart-primary)',
  danger: 'var(--chart-danger)',
  warning: 'var(--chart-warning)',
  success: 'var(--chart-success)',
  info: 'var(--chart-info)',
  muted: 'var(--chart-muted)',
  purple: 'var(--chart-purple)',
  teal: 'var(--chart-teal)',
};

const TONE_TEXT_VAR: Record<ChartTone, string> = {
  primary: 'var(--chart-text-primary)',
  danger: 'var(--chart-text-danger)',
  warning: 'var(--chart-text-warning)',
  success: 'var(--chart-text-success)',
  info: 'var(--chart-text-info)',
  muted: 'var(--chart-text-muted)',
  purple: 'var(--chart-text-purple)',
  teal: 'var(--chart-text-teal)',
};

function useContainerWidth(ref: RefObject<HTMLDivElement | null>, fallbackWidth: number): number {
  const [width, setWidth] = useState(fallbackWidth);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;

    const update = (nextWidth: number) => {
      if (nextWidth > 0) {
        const clamped = Math.max(220, Math.round(nextWidth));
        setWidth((prev) => (prev === clamped ? prev : clamped));
      }
    };

    update(el.getBoundingClientRect().width);

    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width ?? el.getBoundingClientRect().width;
      update(measured);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  return width;
}

function formatCompact(value: number, unit?: string): string {
  if (!Number.isFinite(value)) return '0';
  if (unit === '%') return `${Number(value.toFixed(1))}%`;
  if (unit === 'TB') return `${Number(value.toFixed(2))} TB`;
  if (unit === 'GB') {
    return value >= 1024 ? `${(value / 1024).toFixed(1)} TB` : `${Number(value.toFixed(1))} GB`;
  }
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (Math.abs(value) >= 10_000) return `${(value / 1_000).toFixed(1)}k`;
  return Number.isInteger(value) ? value.toLocaleString() : Number(value.toFixed(2)).toLocaleString();
}

function niceCeiling(rawMax: number, unit?: string): number {
  const isFloatUnit = unit === '%' || unit === 'GB' || unit === 'TB';
  if (rawMax <= 0) return unit === '%' ? 100 : 4;
  if (unit === '%' && rawMax >= 50 && rawMax <= 100) return 100;
  if (!isFloatUnit && rawMax <= 4) return 4;
  if (!isFloatUnit && rawMax <= 20) return Math.ceil(rawMax / 4) * 4;
  const magnitude = 10 ** Math.floor(Math.log10(rawMax));
  const normalized = rawMax / magnitude;
  // Steps chosen so both halves (bars) and quarters (timeseries) land on clean numbers.
  const steps = isFloatUnit
    ? [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]
    : [1, 1.2, 1.6, 2, 2.4, 2.8, 3.2, 4, 4.8, 6, 8, 10];
  const step = steps.find((s) => normalized <= s) ?? 10;
  return Math.round(step * magnitude * 1000) / 1000;
}

function getTooltipPosition(xPx: number, containerWidth: number): {
  alignClass: string;
  leftStyle: string;
} {
  const ratio = containerWidth > 0 ? xPx / containerWidth : 0.5;
  if (containerWidth < 340) {
    if (ratio < 0.5) return { alignClass: ' align-left', leftStyle: '4px' };
    return { alignClass: ' align-right', leftStyle: 'calc(100% - 4px)' };
  }
  const pct = Math.max(2, Math.min(98, ratio * 100));
  if (pct < 28) return { alignClass: ' align-left', leftStyle: `${pct.toFixed(1)}%` };
  if (pct > 72) return { alignClass: ' align-right', leftStyle: `${pct.toFixed(1)}%` };
  return { alignClass: '', leftStyle: `${pct.toFixed(1)}%` };
}

export function TimeSeriesCard({
  chart,
  wide,
  compact: compactOverride,
}: {
  chart: TimeSeriesChart;
  wide?: boolean;
  compact?: boolean;
}) {
  const [hidden, setHidden] = useState<Set<string>>(() => new Set());
  const [hovered, setHovered] = useState<number | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const hitRefs = useRef<(SVGRectElement | null)[]>([]);
  const gradPrefix = useId().replace(/:/g, '');

  const compact = compactOverride ?? Boolean(chart.compact);
  const width = useContainerWidth(wrapRef, compact ? 300 : 620);
  const height = compact ? 148 : 210;

  const visibleSeries = useMemo(
    () => chart.series.filter((s) => !hidden.has(s.key)),
    [chart.series, hidden],
  );
  const activeSeries = visibleSeries.length ? visibleSeries : chart.series;

  const toggleSeries = (key: string) => {
    setHidden((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      if (next.size >= chart.series.length) next.clear();
      return next;
    });
  };

  const points = chart.points;

  const rawMax = useMemo(() => {
    let maxVal = chart.referenceLine?.value ?? 0;
    for (const pt of points) {
      if (chart.variant === 'stacked-bar') {
        const sum = activeSeries.reduce((acc, s) => acc + Math.max(0, pt.values[s.key] ?? 0), 0);
        if (sum > maxVal) maxVal = sum;
      } else {
        for (const s of activeSeries) {
          const v = Math.max(0, pt.values[s.key] ?? 0);
          if (v > maxVal) maxVal = v;
        }
      }
    }
    return maxVal;
  }, [points, activeSeries, chart.variant, chart.referenceLine]);

  const yMax = niceCeiling(rawMax, chart.unit);
  const yTickFractions = compact ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
  const maxTickLen = yTickFractions.reduce(
    (max, f) => Math.max(max, formatCompact(yMax * f, chart.unit).length),
    1,
  );
  const padLeft = Math.max(38, maxTickLen * 7 + 14);
  const padRight = 24;
  const padTop = chart.referenceLine ? 22 : 16;
  const padBottom = 28;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = Math.max(40, height - padTop - padBottom);

  const yTicks = yTickFractions.map((f) => ({
    value: yMax * f,
    y: padTop + plotH * (1 - f),
  }));

  const count = points.length;
  const slotW = count > 0 ? plotW / count : plotW;
  const xFor = (i: number) =>
    chart.variant === 'stacked-bar' || count <= 1
      ? padLeft + slotW * i + slotW / 2
      : padLeft + (plotW * i) / (count - 1);
  const yFor = (val: number) => padTop + plotH - (Math.max(0, Math.min(val, yMax)) / yMax) * plotH;

  const shownXIndices = useMemo(() => {
    if (count === 0) return new Set<number>();
    if (count === 1) return new Set([0]);
    const maxLabelChars = points.reduce((m, pt) => Math.max(m, pt.label.length), 1);
    const minGap = Math.max(48, maxLabelChars * 6.8 + 14);
    const maxLabels = Math.max(2, Math.floor(plotW / minGap));
    const step = Math.max(1, Math.ceil((count - 1) / Math.max(1, maxLabels - 1)));
    const result = new Set<number>([0]);
    let lastX = xFor(0);
    const endX = xFor(count - 1);
    for (let i = step; i < count - 1; i += step) {
      const xi = xFor(i);
      if (xi - lastX >= minGap && endX - xi >= minGap) {
        result.add(i);
        lastX = xi;
      }
    }
    if (endX - lastX >= Math.min(minGap * 0.75, 36)) {
      result.add(count - 1);
    }
    return result;
  }, [count, points, plotW, padLeft, slotW, chart.variant]);

  const hoveredPoint = hovered !== null ? points[hovered] : null;
  const tooltipPos = hovered !== null ? getTooltipPosition(xFor(hovered), width) : null;

  const refY =
    chart.referenceLine && chart.referenceLine.value <= yMax
      ? yFor(chart.referenceLine.value)
      : null;

  return (
    <section
      className={`card chart-card${wide ? ' chart-card--wide' : ''}${compact ? ' chart-card--compact' : ''}`}
      aria-label={chart.title}
    >
      <div className="chart-head">
        <div>
          <h2 className="chart-title">{chart.title}</h2>
          {chart.subtitle && <p className="caption chart-subtitle">{chart.subtitle}</p>}
        </div>
        {chart.series.length > 1 && (
          <div className="chart-legend" role="group" aria-label={`Toggle series for ${chart.title}`}>
            {chart.series.map((s) => {
              const off = hidden.has(s.key);
              return (
                <button
                  key={s.key}
                  type="button"
                  className={`chart-legend-btn${off ? ' off' : ''}`}
                  aria-pressed={!off}
                  onClick={() => toggleSeries(s.key)}
                >
                  <span className="chart-swatch" style={{ background: TONE_VAR[s.tone] }} aria-hidden="true" />
                  <span>{s.label}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {points.length === 0 ? (
        <p className="caption chart-empty">No time-series data points available yet.</p>
      ) : (
        <div
          ref={wrapRef}
          className="chart-svg-wrap"
          onMouseLeave={() => setHovered(null)}
        >
          <svg
            className="chart-svg"
            viewBox={`0 0 ${width} ${height}`}
            width={width}
            height={height}
            role="img"
            aria-label={`${chart.title} chart`}
          >
            {chart.variant === 'area' && (
              <defs>
                {activeSeries.map((s) => (
                  <linearGradient key={s.key} id={`${gradPrefix}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={TONE_VAR[s.tone]} stopOpacity="0.28" />
                    <stop offset="100%" stopColor={TONE_VAR[s.tone]} stopOpacity="0.02" />
                  </linearGradient>
                ))}
              </defs>
            )}

            {/* Horizontal grid lines & Y axis labels */}
            {yTicks.map((tick, idx) => (
              <g key={idx}>
                <line
                  x1={padLeft}
                  x2={width - padRight}
                  y1={tick.y}
                  y2={tick.y}
                  className={idx === 0 ? 'chart-axis-line' : 'chart-grid-line'}
                />
                <text x={padLeft - 8} y={tick.y + 4} textAnchor="end" className="chart-axis-text">
                  {formatCompact(tick.value, chart.unit)}
                </text>
              </g>
            ))}

            {/* Reference line dashed rule */}
            {refY !== null && (
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={refY}
                y2={refY}
                className="chart-ref-line"
              />
            )}

            {/* Stacked Bars */}
            {chart.variant === 'stacked-bar' && points.map((pt, i) => {
              const barW = Math.max(4, Math.min(28, slotW * 0.68));
              const x = xFor(i) - barW / 2;
              let cumulative = 0;
              return (
                <g key={i} className={hovered === i ? 'chart-col active' : 'chart-col'}>
                  {hovered === i && (
                    <rect
                      x={padLeft + slotW * i}
                      y={padTop}
                      width={slotW}
                      height={plotH}
                      className="chart-hover-band"
                    />
                  )}
                  {activeSeries.map((s) => {
                    const v = Math.max(0, pt.values[s.key] ?? 0);
                    if (v <= 0) return null;
                    const yBottom = yFor(cumulative);
                    cumulative += v;
                    const yTop = yFor(cumulative);
                    const h = Math.max(1.5, yBottom - yTop);
                    return (
                      <rect
                        key={s.key}
                        x={x}
                        y={yTop}
                        width={barW}
                        height={h}
                        rx={1.5}
                        fill={TONE_VAR[s.tone]}
                      />
                    );
                  })}
                </g>
              );
            })}

            {/* Area & Line paths */}
            {(chart.variant === 'area' || chart.variant === 'line') && activeSeries.map((s) => {
              const coords = points.map((pt, i) => ({
                x: xFor(i),
                y: yFor(pt.values[s.key] ?? 0),
              }));
              const linePath = coords.map((c, i) => `${i === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
              const areaPath =
                coords.length >= 2
                  ? `${linePath} L ${coords[coords.length - 1].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} L ${coords[0].x.toFixed(1)} ${(padTop + plotH).toFixed(1)} Z`
                  : '';
              return (
                <g key={s.key}>
                  {chart.variant === 'area' && areaPath && (
                    <path d={areaPath} fill={`url(#${gradPrefix}-${s.key})`} />
                  )}
                  <path
                    d={linePath}
                    fill="none"
                    stroke={TONE_VAR[s.tone]}
                    strokeWidth={2.25}
                    strokeLinejoin="round"
                    strokeLinecap="round"
                  />
                  {hovered !== null && coords[hovered] && (
                    <circle
                      cx={coords[hovered].x}
                      cy={coords[hovered].y}
                      r={4.5}
                      fill={TONE_VAR[s.tone]}
                      className="chart-hover-dot"
                    />
                  )}
                </g>
              );
            })}

            {/* Reference line label badge rendered above plotted curves with backdrop */}
            {chart.referenceLine && refY !== null && (() => {
              const label = chart.referenceLine.label;
              const pillH = 18;
              const pillW = Math.min(plotW - 8, Math.max(44, label.length * 6.4 + 14));
              const pillX = width - padRight - pillW;
              const aboveY = refY - pillH - 4;
              const pillY = aboveY >= 2 ? aboveY : Math.min(padTop + plotH - pillH - 2, refY + 4);
              return (
                <g className="chart-ref-badge" pointerEvents="none">
                  <rect
                    x={pillX}
                    y={pillY}
                    width={pillW}
                    height={pillH}
                    rx={3}
                    fill="var(--surface)"
                    fillOpacity={0.92}
                    stroke="var(--border)"
                    strokeWidth={0.75}
                  />
                  <text
                    x={width - padRight - 7}
                    y={pillY + 12.5}
                    textAnchor="end"
                    className="chart-ref-text"
                  >
                    {label}
                  </text>
                </g>
              );
            })()}

            {/* Hover vertical guide for line/area */}
            {(chart.variant === 'area' || chart.variant === 'line') && hovered !== null && (
              <line
                x1={xFor(hovered)}
                x2={xFor(hovered)}
                y1={padTop}
                y2={padTop + plotH}
                className="chart-hover-guide"
              />
            )}

            {/* X-axis labels */}
            {points.map((pt, i) => {
              if (!shownXIndices.has(i)) return null;
              const wideStackedSlot = chart.variant === 'stacked-bar' && slotW >= 56;
              let textAnchor: 'start' | 'middle' | 'end' = 'middle';
              let lx = xFor(i);
              if (i === 0 && !wideStackedSlot) {
                textAnchor = 'start';
                lx = padLeft;
              } else if (i === count - 1 && count > 1 && !wideStackedSlot) {
                textAnchor = 'end';
                lx = width - padRight;
              }
              return (
                <text key={i} x={lx} y={height - 8} textAnchor={textAnchor} className="chart-axis-text">
                  {pt.label}
                </text>
              );
            })}

            {/* Interactive hover, touch & keyboard hit targets */}
            {points.map((pt, i) => {
              const summary = activeSeries
                .map((s) => `${s.label} ${formatCompact(pt.values[s.key] ?? 0, chart.unit)}`)
                .join(', ');
              const rectX =
                chart.variant === 'stacked-bar'
                  ? padLeft + slotW * i
                  : Math.max(padLeft, xFor(i) - slotW / 2);
              const rectW =
                chart.variant === 'stacked-bar'
                  ? slotW
                  : Math.min(width - padRight - rectX, slotW);
              return (
                <rect
                  key={`hit-${i}`}
                  ref={(el) => {
                    hitRefs.current[i] = el;
                  }}
                  className="chart-hit-rect"
                  x={rectX}
                  y={padTop}
                  width={Math.max(4, rectW)}
                  height={plotH}
                  fill="transparent"
                  tabIndex={0}
                  role="button"
                  aria-label={`${pt.label}: ${summary}`}
                  onMouseEnter={() => setHovered(i)}
                  onFocus={() => setHovered(i)}
                  onBlur={() => setHovered((prev) => (prev === i ? null : prev))}
                  onClick={() => setHovered((prev) => (prev === i ? null : i))}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      setHovered(null);
                      e.currentTarget.blur();
                    } else if (e.key === 'ArrowRight') {
                      e.preventDefault();
                      const next = Math.min(count - 1, i + 1);
                      setHovered(next);
                      hitRefs.current[next]?.focus();
                    } else if (e.key === 'ArrowLeft') {
                      e.preventDefault();
                      const prev = Math.max(0, i - 1);
                      setHovered(prev);
                      hitRefs.current[prev]?.focus();
                    } else if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      setHovered((prev) => (prev === i ? null : i));
                    }
                  }}
                />
              );
            })}
          </svg>

          {hovered !== null && hoveredPoint && tooltipPos && (
            <div
              className={`chart-tooltip${tooltipPos.alignClass}`}
              style={{ left: tooltipPos.leftStyle }}
              role="status"
            >
              <div className="chart-tooltip-title">{hoveredPoint.label}</div>
              {activeSeries.map((s) => (
                <div key={s.key} className="chart-tooltip-row">
                  <span className="chart-swatch" style={{ background: TONE_VAR[s.tone] }} aria-hidden="true" />
                  <span className="chart-tooltip-label">{s.label}</span>
                  <strong className="chart-tooltip-val">
                    {formatCompact(hoveredPoint.values[s.key] ?? 0, chart.unit)}
                  </strong>
                </div>
              ))}
              {chart.variant === 'stacked-bar' && activeSeries.length > 1 && (
                <div className="chart-tooltip-total">
                  <span>Total</span>
                  <strong>
                    {formatCompact(
                      activeSeries.reduce((sum, s) => sum + (hoveredPoint.values[s.key] ?? 0), 0),
                      chart.unit,
                    )}
                  </strong>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export function BarCard({
  chart,
  wide,
  compact: compactOverride,
}: {
  chart: BarChart;
  wide?: boolean;
  compact?: boolean;
}) {
  const orientation = chart.orientation ?? 'vertical';
  const compact = compactOverride ?? Boolean(chart.compact);
  const wrapRef = useRef<HTMLDivElement>(null);
  const barRefs = useRef<(SVGGElement | null)[]>([]);
  const measuredWidth = useContainerWidth(wrapRef, compact ? 300 : 460);
  const [activeBar, setActiveBar] = useState<number | null>(null);

  const maxValue = useMemo(() => {
    const raw = chart.items.reduce(
      (max, item) => Math.max(max, item.value, item.secondaryValue ?? 0),
      0,
    );
    return niceCeiling(raw, chart.unit);
  }, [chart.items, chart.unit]);

  if (orientation === 'horizontal') {
    const hasSecondary = chart.items.some((item) => item.secondaryValue !== undefined);
    return (
      <section className={`card chart-card${wide ? ' chart-card--wide' : ''}`} aria-label={chart.title}>
        <div className="chart-head">
          <div>
            <h2 className="chart-title">{chart.title}</h2>
            {chart.subtitle && <p className="caption chart-subtitle">{chart.subtitle}</p>}
          </div>
          {hasSecondary && (
            <div className="chart-legend-note">
              <span className="chart-marker-legend" aria-hidden="true" />
              <span className="caption">Prior snapshot</span>
            </div>
          )}
        </div>

        <div className="hbar-list">
          {chart.items.map((item) => {
            const pctWidth = maxValue > 0 ? Math.min(100, (item.value / maxValue) * 100) : 0;
            const prevPct =
              item.secondaryValue !== undefined && maxValue > 0
                ? Math.min(100, (item.secondaryValue / maxValue) * 100)
                : undefined;
            const formattedVal = formatCompact(item.value, chart.unit);
            const priorText =
              item.secondaryValue !== undefined
                ? `vs ${formatCompact(item.secondaryValue, chart.unit)} ${(item.secondaryLabel ?? 'prior').toLowerCase()}`
                : null;
            const rowAriaLabel = [
              `${item.label}: ${formattedVal}`,
              item.detail,
              priorText,
            ]
              .filter(Boolean)
              .join(', ');

            return (
              <div key={item.label} className="hbar-row" aria-label={rowAriaLabel}>
                <div className="hbar-meta">
                  <span className="hbar-label" title={item.label}>{item.label}</span>
                  <span className="hbar-values">
                    <strong>{formattedVal}</strong>
                    {item.detail && <span className="caption"> · {item.detail}</span>}
                    {priorText && <span className="caption hbar-prior"> · {priorText}</span>}
                  </span>
                </div>
                <div className="hbar-track">
                  <div
                    className="hbar-fill"
                    style={{
                      width: `${Math.max(item.value > 0 ? 2 : 0, pctWidth)}%`,
                      background: TONE_VAR[item.tone ?? 'primary'],
                    }}
                  />
                  {prevPct !== undefined && (
                    <span
                      className="hbar-marker"
                      style={{ left: `${prevPct}%` }}
                      aria-hidden="true"
                    />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>
    );
  }

  // Vertical column chart
  const width = measuredWidth;
  const height = compact ? 148 : 172;
  const yTickFractions = [0, 0.5, 1];
  const maxTickLen = yTickFractions.reduce(
    (max, f) => Math.max(max, formatCompact(maxValue * f, chart.unit).length),
    1,
  );
  const padLeft = Math.max(compact ? 28 : 38, maxTickLen * 7 + (compact ? 12 : 14));
  const padRight = compact ? 8 : 18;
  const padTop = 22;
  const padBottom = 28;
  const plotW = Math.max(40, width - padLeft - padRight);
  const plotH = Math.max(40, height - padTop - padBottom);
  const count = chart.items.length;
  const slotW = count ? plotW / count : plotW;
  const tightXLabels = compact && (width < 260 || slotW < 52);
  const yTicks = yTickFractions.map((f) => ({
    value: maxValue * f,
    y: padTop + plotH * (1 - f),
  }));

  const activeItem = activeBar !== null ? chart.items[activeBar] : null;
  const activeCx = activeBar !== null ? padLeft + slotW * activeBar + slotW / 2 : 0;
  const tooltipPos = activeBar !== null ? getTooltipPosition(activeCx, width) : null;

  return (
    <section
      className={`card chart-card${wide ? ' chart-card--wide' : ''}${compact ? ' chart-card--compact' : ''}`}
      aria-label={chart.title}
    >
      <div className="chart-head">
        <div>
          <h2 className="chart-title">{chart.title}</h2>
          {chart.subtitle && <p className="caption chart-subtitle">{chart.subtitle}</p>}
        </div>
      </div>

      <div
        ref={wrapRef}
        className="chart-svg-wrap"
        onMouseLeave={() => setActiveBar(null)}
      >
        <svg
          className="chart-svg"
          viewBox={`0 0 ${width} ${height}`}
          width={width}
          height={height}
          role="img"
          aria-label={`${chart.title} bar chart`}
        >
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={tick.y}
                y2={tick.y}
                className={idx === 0 ? 'chart-axis-line' : 'chart-grid-line'}
              />
              <text x={padLeft - 8} y={tick.y + 4} textAnchor="end" className="chart-axis-text">
                {formatCompact(tick.value, chart.unit)}
              </text>
            </g>
          ))}

          {chart.items.map((item, i) => {
            const barW = compact
              ? Math.max(14, Math.min(34, slotW * 0.52))
              : Math.max(18, Math.min(48, slotW * 0.54));
            const cx = padLeft + slotW * i + slotW / 2;
            const h = maxValue > 0 ? (item.value / maxValue) * plotH : 0;
            const y = padTop + plotH - h;
            const formatted = formatCompact(item.value, chart.unit);
            const isActive = activeBar === i;

            return (
              <g
                key={item.label}
                ref={(el) => {
                  barRefs.current[i] = el;
                }}
                className={`chart-bar-group${isActive ? ' is-active' : ''}`}
                tabIndex={0}
                role="button"
                aria-label={`${item.label}: ${formatted}${item.detail ? `, ${item.detail}` : ''}`}
                onMouseEnter={() => setActiveBar(i)}
                onFocus={() => setActiveBar(i)}
                onBlur={() => setActiveBar((prev) => (prev === i ? null : prev))}
                onClick={() => setActiveBar((prev) => (prev === i ? null : i))}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    setActiveBar(null);
                    e.currentTarget.blur();
                  } else if (e.key === 'ArrowRight') {
                    e.preventDefault();
                    const next = Math.min(count - 1, i + 1);
                    setActiveBar(next);
                    barRefs.current[next]?.focus();
                  } else if (e.key === 'ArrowLeft') {
                    e.preventDefault();
                    const prev = Math.max(0, i - 1);
                    setActiveBar(prev);
                    barRefs.current[prev]?.focus();
                  } else if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    setActiveBar((prev) => (prev === i ? null : i));
                  }
                }}
              >
                <rect
                  x={padLeft + slotW * i}
                  y={padTop}
                  width={slotW}
                  height={plotH}
                  className={isActive ? 'chart-hover-band' : undefined}
                  fill={isActive ? undefined : 'transparent'}
                />
                <rect
                  x={cx - barW / 2}
                  y={h > 0 ? Math.min(y, padTop + plotH - 2) : padTop + plotH}
                  width={barW}
                  height={h > 0 ? Math.max(2, h) : 0}
                  rx={3.5}
                  fill={TONE_VAR[item.tone ?? 'primary']}
                />
                <text x={cx} y={Math.max(13, y - 6)} textAnchor="middle" className="chart-bar-value">
                  {formatted}
                </text>
                <text
                  x={cx}
                  y={height - 8}
                  textAnchor="middle"
                  className={`chart-axis-text${tightXLabels ? ' chart-axis-text--tight' : ''}`}
                >
                  {item.label}
                </text>
              </g>
            );
          })}
        </svg>

        {activeBar !== null && activeItem && tooltipPos && (
          <div
            className={`chart-tooltip${tooltipPos.alignClass}`}
            style={{ left: tooltipPos.leftStyle }}
            role="status"
          >
            <div className="chart-tooltip-title">{activeItem.label}</div>
            <div className="chart-tooltip-row">
              <span
                className="chart-swatch"
                style={{ background: TONE_VAR[activeItem.tone ?? 'primary'] }}
                aria-hidden="true"
              />
              <span className="chart-tooltip-label">Value</span>
              <strong className="chart-tooltip-val">
                {formatCompact(activeItem.value, chart.unit)}
              </strong>
            </div>
            {activeItem.detail && (
              <div className="chart-tooltip-detail">{activeItem.detail}</div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export function ProgressCard({ chart, wide }: { chart: ProgressListChart; wide?: boolean }) {
  return (
    <section className={`card chart-card${wide ? ' chart-card--wide' : ''}`} aria-label={chart.title}>
      <div className="chart-head">
        <div>
          <h2 className="chart-title">{chart.title}</h2>
          {chart.subtitle && <p className="caption chart-subtitle">{chart.subtitle}</p>}
        </div>
      </div>

      <div className="hbar-list">
        {chart.items.map((item) => {
          const pctFill = item.max > 0 ? Math.min(100, (item.value / item.max) * 100) : 0;
          return (
            <div key={item.label} className="hbar-row">
              <div className="hbar-meta">
                <span className="hbar-label" title={item.label}>{item.label}</span>
                <span className="hbar-values">
                  <strong>{item.valueText}</strong>
                  {item.detail && <span className="caption"> · {item.detail}</span>}
                </span>
              </div>
              <div className="hbar-track">
                <div
                  className="hbar-fill"
                  style={{
                    width: `${Math.max(item.value > 0 ? 2 : 0, pctFill)}%`,
                    background: TONE_VAR[item.tone],
                  }}
                />
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** Each bar has its own name and value, so no legend is needed and nothing suggests a total. */
export function GroupedBarCard({ chart, wide }: { chart: GroupedBarChart; wide?: boolean }) {
  const max = niceCeiling(Math.max(0, ...chart.items.flatMap((item) => chart.series.map((s) => item.values[s.key] ?? 0))));
  return (
    <section className={`card chart-card${wide ? ' chart-card--wide' : ''}`} aria-label={chart.title}>
      <div className="chart-head">
        <div>
          <h2 className="chart-title">{chart.title}</h2>
          {chart.subtitle && <p className="caption chart-subtitle">{chart.subtitle}</p>}
        </div>
      </div>

      <div className="hbar-list">
        {chart.items.map((item) => (
          <div key={item.label} className="hbar-row" role="group" aria-label={item.label}>
            <span className="hbar-label">{item.label}</span>
            {chart.series.map((s) => {
              const value = item.values[s.key] ?? 0;
              return (
                <div key={s.key} className="hbar-series">
                  <span>{s.label}</span>
                  <div className="hbar-track">
                    <div className="hbar-fill" style={{ width: `${value > 0 ? Math.max(2, (value / max) * 100) : 0}%`, background: TONE_VAR[s.tone] }} />
                  </div>
                  <strong>{formatCompact(value)}</strong>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </section>
  );
}

export function MetricGridCard({ chart, wide }: { chart: MetricGridChart; wide?: boolean }) {
  return (
    <section className={`card chart-card${wide ? ' chart-card--wide' : ''}`} aria-label={chart.title}>
      <div className="chart-head">
        <div>
          <h2 className="chart-title">{chart.title}</h2>
          {chart.subtitle && <p className="caption chart-subtitle">{chart.subtitle}</p>}
        </div>
      </div>

      <div className="metric-tile-grid">
        {chart.items.map((item) => (
          <div key={item.label} className="metric-tile">
            <div className="metric-tile-head">
              {item.tone && (
                <span className="chart-swatch" style={{ background: TONE_VAR[item.tone] }} aria-hidden="true" />
              )}
              <span className="metric-tile-label">{item.label}</span>
            </div>
            <div className="metric-tile-body">
              <strong className="metric-tile-value">{item.value}</strong>
              {item.share && (
                <span
                  className="metric-tile-share"
                  style={item.tone ? { color: TONE_TEXT_VAR[item.tone] } : undefined}
                >
                  {item.share}
                </span>
              )}
            </div>
            {item.detail && <span className="caption metric-tile-detail">{item.detail}</span>}
          </div>
        ))}
      </div>
    </section>
  );
}

function chartIntrinsicallyWide(chart: ServiceChart): boolean {
  return chart.kind === 'metrics' && chart.items.length >= 5;
}

function chartPrefersWideQuarter(chart: ServiceChart): boolean {
  if (chart.kind === 'timeseries' && chart.points.length >= 10) return true;
  if (chart.kind === 'metrics' && chart.items.length >= 5) return true;
  return false;
}

/**
 * Standard 2-column grid: pair charts 50/50; expand a lone or trailing orphan to full width.
 * Inside .service-insights-split the grid has one column, so a wide card still fits its half.
 */
function wideFlagsForTwoColumn(charts: ServiceChart[]): boolean[] {
  const flags = charts.map(chartIntrinsicallyWide);
  let openHalfIndex: number | null = null;

  for (let i = 0; i < charts.length; i++) {
    if (flags[i]) {
      if (openHalfIndex !== null) {
        flags[openHalfIndex] = true;
        openHalfIndex = null;
      }
      continue;
    }
    if (openHalfIndex === null) {
      openHalfIndex = i;
    } else {
      openHalfIndex = null;
    }
  }
  if (openHalfIndex !== null) {
    flags[openHalfIndex] = true;
  }
  return flags;
}

export function ChartSection({ charts }: { charts?: ServiceChart[] }) {
  if (!charts?.length) return null;

  const compactCount = charts.filter(
    (c) => (c.kind === 'timeseries' || c.kind === 'bars') && c.compact,
  ).length;
  const useQuarterGrid = compactCount >= 2;

  const wideFlags = useQuarterGrid
    ? charts.map((chart) => {
        if ((chart.kind === 'timeseries' || chart.kind === 'bars') && chart.compact) {
          return false;
        }
        return chartPrefersWideQuarter(chart);
      })
    : wideFlagsForTwoColumn(charts);

  return (
    <section className="section-block" aria-label="Visual insights">
      <div className={`chart-grid${useQuarterGrid ? ' chart-grid--quarters' : ''}`}>
        {charts.map((chart, index) => {
          const wide = wideFlags[index];
          const isCompact = useQuarterGrid && 'compact' in chart && Boolean(chart.compact);
          if (chart.kind === 'timeseries') {
            return <TimeSeriesCard key={chart.id} chart={chart} wide={wide} compact={isCompact} />;
          }
          if (chart.kind === 'bars') {
            return <BarCard key={chart.id} chart={chart} wide={wide} compact={isCompact} />;
          }
          if (chart.kind === 'metrics') {
            return <MetricGridCard key={chart.id} chart={chart} wide={wide} />;
          }
          if (chart.kind === 'grouped-bars') {
            return <GroupedBarCard key={chart.id} chart={chart} wide={wide} />;
          }
          return <ProgressCard key={chart.id} chart={chart} wide={wide} />;
        })}
      </div>
    </section>
  );
}
