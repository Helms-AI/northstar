import type { ReactElement } from 'react';
import docsBundle from 'virtual:plugin-docs';
import type { DocsVirtualModule } from '@helms-ai/docs';
import siteConfig from '../plugin.site.json';
import { NorthstarSitePage } from './components/pages/NorthstarSitePage';
import { GuideSite, type GuideExtension } from './templates/GuideSite';
import type { PluginSiteConfig, PluginVersionMeta } from './types';

const FALLBACK_META: PluginVersionMeta = {
  name: siteConfig.name,
  version: siteConfig.version,
  tag: `v${siteConfig.version}`,
  commit: 'dev',
  builtAt: '2026-12-11T00:00:00Z',
  marketplace: siteConfig.marketplace,
  source: 'plugin.site.json',
};

export interface AppProps {
  config?: PluginSiteConfig;
  meta?: PluginVersionMeta;
  docs?: DocsVirtualModule;
  extension?: GuideExtension;
}

export function App({
  config = siteConfig,
  meta,
  docs = docsBundle,
  extension,
}: AppProps = {}): ReactElement {
  const versionMeta: PluginVersionMeta =
    meta ?? (typeof __PLUGIN_META__ !== 'undefined' ? __PLUGIN_META__ : FALLBACK_META);

  if (extension) {
    return <GuideSite config={config} meta={versionMeta} docs={docs} extension={extension} />;
  }

  return <NorthstarSitePage config={config} meta={versionMeta} docs={docs} />;
}
