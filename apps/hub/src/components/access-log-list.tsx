import { ACCESS_KIND_LABELS, type AccessLogEntry, type AccessLogKind } from '@docs-hub/shared'
import { Link } from '@tanstack/react-router'
import { KeyRound, Link2, type LucideIcon, ShieldX, UserRound } from 'lucide-react'
import { type LogDay, placeOf } from '@/lib/access-log'

const KIND_ICONS: Record<AccessLogKind, LucideIcon> = {
  owner: UserRound,
  password: KeyRound,
  link: Link2,
  denied: ShieldX,
}

/** The log under a heading per day. `ofOnePage` leaves out the name of the page, the same in every row. */
export function AccessLogList({ days, ofOnePage }: { days: LogDay[]; ofOnePage: boolean }) {
  return (
    <div className="flex min-w-0 flex-col gap-5">
      {days.map(({ title, entries }) => (
        <section key={title} aria-label={title} className="min-w-0">
          <h2 className="font-semibold text-base">{title}</h2>
          <ul className="mt-2 min-w-0 divide-y divide-border rounded-2xl border border-border bg-card text-card-foreground">
            {entries.map(({ entry, time }) => (
              <LogRow key={entry.id} entry={entry} time={time} ofOnePage={ofOnePage} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function LogRow({ entry, time, ofOnePage }: { entry: AccessLogEntry; time: string; ofOnePage: boolean }) {
  const { slug, title, kind, at } = entry
  const Icon = KIND_ICONS[kind]
  const place = placeOf(entry)
  const how = ACCESS_KIND_LABELS[kind]
  return (
    <li className="relative flex min-h-11 min-w-0 items-start gap-3 px-4 py-3 text-sm has-[a:hover]:bg-muted/40">
      <Icon
        aria-hidden="true"
        className={`mt-0.5 size-4 shrink-0 ${kind === 'denied' ? 'text-destructive' : 'text-muted-foreground'}`}
      />
      <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <p className="font-medium">
          {ofOnePage ? (
            how
          ) : title === null ? (
            slug
          ) : (
            // The whole row is the target.
            <Link
              to="/pages/$slug"
              params={{ slug }}
              className="outline-none after:absolute after:inset-0 after:content-[''] focus-visible:after:outline-2 focus-visible:after:outline-foreground"
            >
              {title}
            </Link>
          )}
        </p>
        {(!ofOnePage || place) && (
          <p className="text-muted-foreground">
            {!ofOnePage && how}
            {!ofOnePage && place && ' · '}
            {place && <bdi>{place}</bdi>}
          </p>
        )}
      </div>
      <time dateTime={at} className="shrink-0 text-muted-foreground tabular-nums">
        {time}
      </time>
    </li>
  )
}
