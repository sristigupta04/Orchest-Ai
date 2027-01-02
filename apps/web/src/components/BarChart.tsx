'use client';

import { useId, useState, type KeyboardEvent } from 'react';
import { Card, CardHeader, cx } from './ui';

export interface ChartSeries {
  name: string;
  color: string;
}
export interface ChartDay {
  /** YYYY-MM-DD in UTC. */
  day: string;
  /** One value for each series. */
  values: number[];
}

const dayLabel = (day: string) => new Date(`${day}T00:00:00Z`).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** A round number at or above the largest value, so that the top line is easy to read. */
function niceMax(value: number): number {
  if (value <= 4) return 4;
  const power = 10 ** Math.floor(Math.log10(value));
  return ([1, 1.5, 2, 3, 4, 5, 6, 8, 10].find((step) => step * power >= value) ?? 10) * power;
}

/** Stacked bars, one for each day. Mouse, touch and arrow keys select a day, and a table has every number. */
export function BarChart({
  title,
  description,
  series,
  days,
  format = (value) => value.toLocaleString(),
  note,
}: {
  title: string;
  description?: string;
  series: ChartSeries[];
  days: ChartDay[];
  format?: (value: number) => string;
  /** More about a day, for example the number of calls. */
  note?: (index: number) => string;
}) {
  const [active, setActive] = useState<number | null>(null);
  const titleId = useId();
  const total = (day: ChartDay) => day.values.reduce((sum, value) => sum + value, 0);
  const max = niceMax(Math.max(...days.map(total), 0));
  const describe = (index: number) => {
    const day = days[index]!;
    const values = series.map(({ name }, position) => `${format(day.values[position] ?? 0)} ${name.toLowerCase()}`).join(', ');
    return `${dayLabel(day.day)}: ${values}${note ? `, ${note(index)}` : ''}`;
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const last = days.length - 1;
    const now = active ?? last;
    const next = { ArrowLeft: now - 1, ArrowDown: now - 1, ArrowRight: now + 1, ArrowUp: now + 1, Home: 0, End: last }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    setActive(Math.min(last, Math.max(0, next)));
  };
  return (
    <Card>
      <CardHeader
        title={<span id={titleId}>{title}</span>}
        description={description}
        action={
          series.length > 1 && (
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
              {series.map(({ name, color }) => (
                <li key={name} className="flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-sm forced-color-adjust-none" style={{ background: color }} aria-hidden="true" />
                  {name}
                </li>
              ))}
            </ul>
          )
        }
      />
      <div className="p-5">
        <p className="mb-2 min-h-5 text-xs text-slate-600">{active === null ? 'Select a day to see its numbers.' : describe(active)}</p>
        <div className="flex gap-2">
          <div className="flex h-40 flex-col justify-between text-right text-xs tabular-nums text-slate-500" aria-hidden="true">
            <span className="-mt-2">{format(max)}</span>
            <span>{format(max / 2)}</span>
            <span className="-mb-2">0</span>
          </div>
          <div
            role="slider"
            tabIndex={0}
            aria-labelledby={titleId}
            aria-valuemin={1}
            aria-valuemax={days.length}
            aria-valuenow={(active ?? days.length - 1) + 1}
            aria-valuetext={describe(active ?? days.length - 1)}
            onFocus={() => setActive((value) => value ?? days.length - 1)}
            onKeyDown={onKeyDown}
            onMouseLeave={() => setActive(null)}
            className="relative flex h-40 min-w-0 flex-1 items-stretch gap-0.5 rounded-sm border-b border-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ocean-500 focus-visible:ring-offset-2"
          >
            <span className="pointer-events-none absolute inset-x-0 top-0 border-t border-slate-100" />
            <span className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-slate-100" />
            {days.map((day, index) => (
              <span
                key={day.day}
                onMouseEnter={() => setActive(index)}
                onClick={() => setActive(index)}
                className={cx('relative flex min-w-0 flex-1 flex-col-reverse items-center gap-0.5', active === index && 'bg-slate-100')}
              >
                {day.values.map(
                  (value, position) =>
                    value > 0 && (
                      <span
                        key={position}
                        className="w-full max-w-6 shrink-0 forced-color-adjust-none last:rounded-t"
                        style={{ background: series[position]!.color, height: `max(2px, calc(${(value / max) * 100}% - 2px))` }}
                      />
                    ),
                )}
              </span>
            ))}
          </div>
        </div>
        <div className="mt-1.5 flex justify-between pl-8 text-xs text-slate-500" aria-hidden="true">
          <span>{dayLabel(days[0]!.day)}</span>
          <span>{dayLabel(days.at(-1)!.day)}</span>
        </div>
        <details className="mt-3 text-sm">
          <summary className="inline-block cursor-pointer py-1 text-xs font-medium text-ocean-700 hover:text-ocean-800">Show as table</summary>
          <div tabIndex={0} role="region" aria-label={`${title}, table`} className="mt-2 max-h-64 overflow-auto rounded-lg border border-slate-200">
            <table className="w-full text-left text-xs tabular-nums">
              <thead className="text-slate-500">
                <tr>
                  <th className="px-3 py-2 font-medium">Day (UTC)</th>
                  {series.map(({ name }) => (
                    <th key={name} className="px-3 py-2 text-right font-medium">
                      {name}
                    </th>
                  ))}
                  {note && <th className="px-3 py-2 text-right font-medium">More</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {days.map((day, index) => (
                  <tr key={day.day}>
                    <td className="px-3 py-1.5">{dayLabel(day.day)}</td>
                    {series.map(({ name }, position) => (
                      <td key={name} className="px-3 py-1.5 text-right">
                        {format(day.values[position] ?? 0)}
                      </td>
                    ))}
                    {note && <td className="px-3 py-1.5 text-right">{note(index)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      </div>
    </Card>
  );
}
