import { useEffect, useRef, useState } from 'react'

/**
 * Responsive stacked bar chart (SVG, theme aware). Negative values stack below zero.
 *
 * series: [{ key, color }] in stacking order
 * bars: [{ key, values: { [series key]: number }, noData (drawn as a dash), disabled (can't be selected),
 *          topLabel, bottomLabel, showLabel, isToday, isSelected, ariaLabel }]
 * onSelect(index): bar click / keyboard select
 */
const GAP = 2 // between segments
const STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000]

const StackedBarChart = ({ bars, series, onSelect, height = 260, label }) => {
  const wrapRef = useRef(null)
  const [width, setWidth] = useState(0)

  useEffect(() => {
    const el = wrapRef.current
    if (!el) return undefined
    const update = () => setWidth(Math.max(240, el.clientWidth))
    update()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const stackHeight = (values, sign) => series.reduce((sum, s) => sum + Math.max(0, sign * (values?.[s.key] || 0)), 0)
  const highest = Math.max(10, ...bars.map((b) => stackHeight(b.values, 1)))
  const lowest = Math.max(0, ...bars.map((b) => stackHeight(b.values, -1)))
  const step = STEPS.find((s) => (highest + lowest) / s <= 6) || 2000
  const yMax = Math.ceil(highest / step) * step
  const yMin = -Math.ceil(lowest / step) * step
  const ticks = []
  for (let v = yMin; v <= yMax; v += step) ticks.push(v)

  const padL = 34
  const padR = 8
  const padT = 12
  const padB = 36
  const plotW = width - padL - padR
  const plotH = height - padT - padB
  const slot = bars.length ? plotW / bars.length : plotW
  const barW = Math.max(3, Math.min(24, slot * (bars.length > 10 ? 0.7 : 0.5)))
  const y = (v) => padT + ((yMax - v) / (yMax - yMin)) * plotH

  // Segments from the zero line outward, up for points earned and down for points lost.
  const segments = (values) => {
    let up = 0
    let down = 0
    return series.flatMap(({ key, color }) => {
      const v = values?.[key] || 0
      if (!v) return []
      const from = v > 0 ? up : down
      if (v > 0) up += v
      else down += v
      const top = y(Math.max(from, from + v))
      const h = Math.abs(y(from) - y(from + v))
      const gap = from !== 0 && h > GAP + 1 ? GAP : 0 // on the side nearest zero
      return [{ key, color, y: v > 0 ? top : top + gap, h: Math.max(1, h - gap) }]
    })
  }

  return (
    <div ref={wrapRef} className="w-full min-w-0 overflow-hidden" style={{ minHeight: height }}>
      {width > 0 && (
        <svg width={width} height={height} role="group" aria-label={label} className="block select-none">
          {ticks.map((t) => (
            <g key={t}>
              <line x1={padL} x2={width - padR} y1={y(t)} y2={y(t)} className="stroke-[rgb(var(--line))]" strokeWidth="1" />
              <text x={padL - 8} y={y(t)} textAnchor="end" dominantBaseline="middle" className="fill-[rgb(var(--ink-subtle))] text-[10px] font-medium">
                {t < 0 ? `−${-t}` : t}
              </text>
            </g>
          ))}

          {bars.map((b, i) => {
            const cx = padL + slot * i + slot / 2
            const interactive = b.disabled
              ? { 'aria-disabled': true }
              : {
                  className: 'cursor-pointer outline-none [&:focus-visible>.hit]:stroke-blue-500',
                  tabIndex: 0,
                  onClick: () => onSelect?.(i),
                  onKeyDown: (e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      onSelect?.(i)
                    }
                  },
                }
            return (
              <g key={b.key ?? i} role="button" aria-label={b.ariaLabel} aria-pressed={!!b.isSelected} {...interactive}>
                {!b.disabled && <title>{b.ariaLabel}</title>}
                {b.isSelected && (
                  <rect x={cx - slot / 2 + 1} y={padT} width={Math.max(1, slot - 2)} height={plotH} rx="6" className="fill-[rgb(var(--brand-soft))]" />
                )}
                {segments(b.values).map((s) => (
                  <rect key={s.key} x={cx - barW / 2} y={s.y} width={barW} height={s.h} rx={Math.min(2, s.h / 2)} style={{ fill: s.color }} />
                ))}
                {b.noData && (
                  <line x1={cx - 4} x2={cx + 4} y1={y(stackHeight(b.values, 1)) - 7} y2={y(stackHeight(b.values, 1)) - 7} className="stroke-[rgb(var(--ink-subtle))]" strokeWidth="2" strokeLinecap="round" />
                )}
                {b.isToday && <circle cx={cx} cy={padT + plotH + 8} r="2.5" className="fill-blue-500" />}
                {b.showLabel !== false && (
                  <g opacity={b.disabled ? 0.5 : 1}>
                    <text x={cx} y={height - 16} textAnchor="middle" className={`text-[10px] font-semibold ${b.isSelected ? 'fill-[rgb(var(--brand-ink))]' : 'fill-[rgb(var(--ink-muted))]'}`}>
                      {b.topLabel}
                    </text>
                    <text x={cx} y={height - 4} textAnchor="middle" className="fill-[rgb(var(--ink-subtle))] text-[9px] font-medium uppercase">
                      {b.bottomLabel}
                    </text>
                  </g>
                )}
                {/* full-height hit area, on top so thin bars are easy to tap */}
                <rect className="hit" x={cx - slot / 2 + 1} y={padT} width={Math.max(1, slot - 2)} height={plotH + padB} rx="6" fill="transparent" strokeWidth="2" />
              </g>
            )
          })}

          {/* Zero line */}
          <line x1={padL} x2={width - padR} y1={y(0)} y2={y(0)} className="stroke-[rgb(var(--line-strong))]" strokeWidth="1" pointerEvents="none" />
        </svg>
      )}
    </div>
  )
}

export default StackedBarChart
