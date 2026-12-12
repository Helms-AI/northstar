import { useEffect, useRef, useState } from 'react';
import {
  DocsBrowser,
  DocsSearchModal,
  useDocsRouter,
  type DocsVirtualModule,
} from '@helms-ai/docs';
import { RoadmapExplorerFacade, type ExplorerState, type WebhookSamplePreset } from '../../state/roadmapExplorerFacade';
import type { PluginSiteConfig, PluginVersionMeta } from '../../types';
import { NorthstarWorkbench } from '../organisms/NorthstarWorkbench';
import { NorthstarSiteTemplate } from '../templates/NorthstarSiteTemplate';

export interface NorthstarSitePageProps {
  readonly config: PluginSiteConfig;
  readonly meta: PluginVersionMeta;
  readonly docs: DocsVirtualModule;
}

/** Atomic Design — Page: Connects RoadmapExplorerFacade (GoF Facade + Observer) to NorthstarSiteTemplate. */
export function NorthstarSitePage({ config, meta, docs }: NorthstarSitePageProps) {
  const { route, isDocs, navigate } = useDocsRouter();
  const [searchOpen, setSearchOpen] = useState(false);

  const facadeRef = useRef<RoadmapExplorerFacade | null>(null);
  if (!facadeRef.current) {
    facadeRef.current = new RoadmapExplorerFacade();
  }
  const facade = facadeRef.current;
  const [explorerState, setExplorerState] = useState<ExplorerState>(() => facade.snapshot());

  useEffect(() => {
    if (isDocs) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDocs]);

  const hasDocs = docs.manifest.conceptCount > 0;

  const handleSimulateWebhook = (preset: WebhookSamplePreset) => {
    void facade.simulateWebhook(preset).then(setExplorerState);
  };

  return (
    <NorthstarSiteTemplate
      config={config}
      meta={meta}
      hasDocs={hasDocs}
      docsConceptCount={docs.manifest.conceptCount}
      isDocsView={isDocs}
      onNavigate={navigate}
      onSearchClick={hasDocs ? () => setSearchOpen(true) : undefined}
      docsView={
        <DocsBrowser
          manifest={docs.manifest}
          route={route}
          onNavigate={navigate}
          inlineConcepts={docs.inlineConcepts}
          initialSearchIndex={docs.searchIndex}
          searchOpen={searchOpen}
          onSearchOpenChange={setSearchOpen}
        />
      }
      workbenchSlot={
        <NorthstarWorkbench
          state={explorerState}
          selectedStep={facade.selectedStep()}
          onSelectStep={(id) => setExplorerState(facade.selectStep(id))}
          onFilterTier={(tier) => setExplorerState(facade.setFilters(tier, explorerState.horizonFilter))}
          onFilterHorizon={(horizon) => setExplorerState(facade.setFilters(explorerState.tierFilter, horizon))}
          onTogglePin={(id) => setExplorerState(facade.toggleHumanPin(id))}
          onPromote={(id) => setExplorerState(facade.promoteStep(id))}
          onUndo={() => setExplorerState(facade.undo())}
          onSimulateWebhook={handleSimulateWebhook}
        />
      }
      searchModalSlot={
        !isDocs && hasDocs ? (
          <DocsSearchModal
            open={searchOpen}
            onClose={() => setSearchOpen(false)}
            manifest={docs.manifest}
            initialSearchIndex={docs.searchIndex}
            onNavigate={navigate}
          />
        ) : null
      }
    />
  );
}
