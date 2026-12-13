import type { ReactElement, ReactNode } from 'react';
import { PluginSiteTemplate, SectionBand } from '@helms-ai/ui';
import { openSourceLink } from '../../templates/GuideSite';
import type { PluginSiteConfig, PluginVersionMeta } from '../../types';

export interface NorthstarSiteTemplateProps {
  readonly config: PluginSiteConfig;
  readonly meta: PluginVersionMeta;
  readonly hasDocs: boolean;
  readonly docsConceptCount: number;
  readonly isDocsView: boolean;
  readonly onNavigate: (href: string) => void;
  readonly onSearchClick?: (() => void) | undefined;
  readonly docsView: ReactNode;
  readonly workbenchSlot: ReactNode;
  readonly searchModalSlot?: ReactNode;
}

/** Atomic Design — Template: Composes @helms-ai/ui PluginSiteTemplate with the live Northstar Workbench. */
export function NorthstarSiteTemplate({
  config,
  meta,
  hasDocs,
  docsConceptCount,
  isDocsView,
  onNavigate,
  onSearchClick,
  docsView,
  workbenchSlot,
  searchModalSlot,
}: NorthstarSiteTemplateProps): ReactElement {
  return (
    <>
      <PluginSiteTemplate
        config={config}
        extraNavLinks={[openSourceLink(config.name)]}
        meta={meta}
        hasDocs={hasDocs}
        docsConceptCount={docsConceptCount}
        isDocsView={isDocsView}
        onNavigate={onNavigate}
        onSearchClick={onSearchClick}
        docsView={docsView}
      />
      {!isDocsView && (
        <SectionBand
          id="workbench"
          heading="Interactive DAG & Event-Driven Webhook Router"
          subhead="Running Northstar's browser-native strict TypeScript core directly in your browser — inspect tri-agent consensus, toggle human pins with Memento undo, or simulate GitHub Webhook routing."
        >
          {workbenchSlot}
        </SectionBand>
      )}
      {searchModalSlot}
    </>
  );
}
