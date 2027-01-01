import { Link, useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { useProjects } from '@/api/queries'
import type { ProjectId } from '@/api/types'
import { LanguageSwitcher } from '@/components/LanguageSwitcher'
import { LiveConnectionBadge } from '@/components/LiveConnectionBadge'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'

/** Top bar of the proposals page; switching the project keeps you reviewing. */
export function ProposalsHeader({ projectId }: { projectId: ProjectId }) {
  const { t } = useTranslation('proposals')
  const navigate = useNavigate()
  const projects = useProjects().data?.projects ?? []
  const options = projects.some((one) => one.projectId === projectId)
    ? projects
    : [{ projectId, awaitingReviewCount: 0 }, ...projects]

  return (
    <header className="border-border bg-card flex h-11 shrink-0 items-center gap-3 border-b px-3">
      <nav aria-label={t('header.label')} className="flex min-w-0 items-center gap-2">
        <Link to="/projects" className="text-muted-foreground hover:text-foreground rounded-sm text-sm">
          {t('header.projects')}
        </Link>
        <span aria-hidden="true" className="text-muted-foreground">
          /
        </span>
        <select
          aria-label={t('header.project')}
          value={projectId}
          onChange={(event) =>
            void navigate({ to: '/projects/$projectId/proposals', params: { projectId: event.target.value }, search: {} })
          }
          className="border-graphite-600 bg-background h-7 min-w-0 rounded-md border px-2 font-mono text-sm"
        >
          {options.map((one) => (
            <option key={one.projectId} value={one.projectId} translate="no">
              {one.awaitingReviewCount > 0 ? `${one.projectId} (${one.awaitingReviewCount})` : one.projectId}
            </option>
          ))}
        </select>
        <h1 className="text-sm font-semibold">{t('header.title')}</h1>
      </nav>
      <div className="ml-auto flex shrink-0 items-center gap-2">
        <Button asChild variant="outline" size="sm" className="h-7">
          <Link to="/projects/$projectId" params={{ projectId }}>
            {t('header.cockpit')}
          </Link>
        </Button>
        <LiveConnectionBadge />
        <Separator orientation="vertical" className="h-5" />
        <LanguageSwitcher />
      </div>
    </header>
  )
}
