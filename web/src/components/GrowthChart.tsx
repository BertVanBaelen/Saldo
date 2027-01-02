// Value against own money over a period (2.0): `BalanceLine` with its second line, the amounts at the right, the first and last day
// below and the legend. Shared by Rekening ("Rente", "Groei") and Vermogen ("Gegroeid"), each with its own words. It takes the colour
// of the card around it (`--acc`). Its first and last figures are its text alternative.
import { amountTicks, plotPercent, plotRange } from '../lib/balanceChart';
import { dateShort, dateYear, eur, eur0 } from '../lib/format';
import type { Growth } from '../lib/types';
import { BalanceLine } from './BalanceLine';
import './GrowthChart.css';

export interface GrowthChartProps {
  /** In date order, one a week. */
  points: Growth['points'];
  /** What it shows, for who does not see it: "Saldo tegenover wat je zelf spaarde". */
  label: string;
  /** The words of the legend: the value, your own money and what lies between them. */
  value: string;
  own: string;
  growth: string;
}

/** A figure below the chart: "onbekend" for a growth of 0 that is not known (`unknown` of the server), "deels onbekend" below any other. */
export function GrowthStat({ label, cents, unknown = false }: { label: string; cents: number; unknown?: boolean }) {
  return (
    <span className="rkd-stat">
      <span className="rkd-stat-label">{label}</span>
      <span className="mono rkd-stat-value">{unknown && cents === 0 ? 'onbekend' : eur(cents, true)}</span>
      {unknown && cents !== 0 && <span className="rkd-stat-label">deels onbekend</span>}
    </span>
  );
}

export function GrowthChart({ points, label, value, own, growth }: GrowthChartProps) {
  // It began today; from tomorrow on there are two days.
  if (points.length < 2) return <p className="gc-empty">Vanaf morgen zie je hier het verloop.</p>;
  const values = points.map((p) => ({ date: p.date, balance: p.value }));
  const owns = points.map((p) => ({ date: p.date, balance: p.own }));
  const ends = [points[0], points[points.length - 1]];
  const [lo, hi] = plotRange([...values, ...owns].map((p) => p.balance));
  const top = (cents: number) => ((hi - cents) / (hi - lo)) * 100 + '%';
  return (
    <>
      <div className="gc-plot">
        <div
          className="gc-plot-in"
          role="img"
          aria-label={label + '. ' + ends.map((p) => dateYear(p.date) + ': ' + eur(p.value) + ', waarvan ' + eur(p.own) + ' ' + own.toLowerCase() + '.').join(' ')}
        >
          {amountTicks(lo, hi).map((c) => (
            <span className="gc-tick" style={{ top: top(c) }} key={c}>
              <span>{eur0(c)}</span>
            </span>
          ))}
          <BalanceLine points={values} compare={owns} start={ends[0].date} end={ends[1].date} buffer={null} />
          <span className="gc-dot" style={{ left: plotPercent(1) + '%', top: top(ends[1].value) }} />
        </div>
        <div className="gc-axis" aria-hidden="true">
          {ends.map((p) => (
            <span key={p.date}>{dateShort(p.date) + ' ' + p.date.slice(0, 4)}</span>
          ))}
        </div>
      </div>
      <div className="legend gc-legend">
        <span>
          <i className="gc-key-line" />
          {value}
        </span>
        <span>
          <i className="gc-key-dash" />
          {own}
        </span>
        <span>
          <i className="gc-key-gap" />
          {growth}
        </span>
      </div>
    </>
  );
}
