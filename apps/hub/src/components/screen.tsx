import { Link } from '@tanstack/react-router'
import { ArrowLeft } from 'lucide-react'
import type { ReactNode } from 'react'
import { lastCatalogSearch } from '@/lib/catalog-memory'
import { useDocumentTitle } from '@/lib/use-document-title'

/** Page frame of every signed-in screen: phone width first, inside the safe areas. */
export function Screen({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto max-w-2xl pt-4 pr-[max(1rem,env(safe-area-inset-right))] pb-[max(2.5rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))] sm:pr-[max(1.5rem,env(safe-area-inset-right))] sm:pl-[max(1.5rem,env(safe-area-inset-left))]">
      {children}
    </main>
  )
}

/** Header of a screen below the catalog: a way back and the title, which also names the browser tab. */
export function ScreenHeader({ title, children }: { title: string; children?: ReactNode }) {
  useDocumentTitle(title)
  return (
    <header>
      <Link
        to="/"
        // Back to the list as the owner left it: same search, same filters.
        search={lastCatalogSearch()}
        className="-ml-2 inline-flex h-11 items-center gap-1.5 rounded-xl px-2 text-muted-foreground text-sm outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-foreground"
      >
        <ArrowLeft aria-hidden="true" className="size-4" />
        Danh mục
      </Link>
      <h1 className="mt-1 font-semibold text-2xl leading-tight [overflow-wrap:anywhere]">{title}</h1>
      {children}
    </header>
  )
}

/** A titled block of a screen. */
export function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="mt-8 min-w-0">
      <h2 id={id} className="font-semibold text-lg">
        {title}
      </h2>
      <div className="mt-3 min-w-0">{children}</div>
    </section>
  )
}
