import { fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';
import type { GuideExtension } from './templates/GuideSite';
import { resolveVersionMeta } from '../scripts/resolve-version.mjs';

const TEST_META = {
  name: 'demo-plugin',
  version: '1.4.2',
  tag: 'v1.4.2',
  commit: 'abc1234',
  builtAt: '2026-12-10T18:00:00Z',
  marketplace: 'Helms-AI/marketplace',
  source: 'plugin.json',
};

describe('Plugin site template', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('displays the live plugin version across header, build facts, and status bar', () => {
    render(<App meta={TEST_META} />);
    const versionMatches = screen.getAllByText('v1.4.2');
    expect(versionMatches.length).toBeGreaterThanOrEqual(3);
    expect(screen.getAllByText('abc1234').length).toBeGreaterThanOrEqual(2);
  });

  it('exposes the Documentation link in the header and renders the OKF /docs browser', () => {
    render(<App meta={TEST_META} />);
    const docsLinks = screen.getAllByRole('link', { name: 'Documentation' });
    expect(docsLinks.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(docsLinks[0]!);
    expect(window.location.pathname).toBe('/docs');
    expect(screen.getByRole('heading', { level: 1, name: /documentation/i })).toBeInTheDocument();
  });

  it('keeps the workbench by default and shares docs navigation with an opt-in guide', () => {
    const extension: GuideExtension = {
      navigation: [{ label: 'Roadmap guide', href: '/guide' }],
      entries: [],
      renderPage: (path) => <h1>Roadmap guide {path}</h1>,
    };
    const { rerender } = render(<App meta={TEST_META} />);
    const graph = { name: /Interactive Northstar Roadmap Dependency Graph/i };
    expect(screen.getByRole('img', graph)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Roadmap guide' })).not.toBeInTheDocument();

    rerender(<App meta={TEST_META} extension={extension} />);
    expect(screen.queryByRole('img', graph)).not.toBeInTheDocument();
    const nav = within(screen.getByRole('navigation', { name: 'Primary' }));
    fireEvent.click(nav.getByRole('link', { name: 'Documentation' }));
    expect(screen.getByRole('heading', { level: 1, name: /documentation/i })).toBeInTheDocument();
    fireEvent.click(nav.getByRole('link', { name: 'Roadmap guide' }));
    expect(screen.getByRole('heading', { name: 'Roadmap guide /guide' })).toBeInTheDocument();
  });

  it('switches harness install commands when selecting another tab', () => {
    render(<App meta={TEST_META} />);
    const codexTab = screen.getByRole('tab', { name: 'OpenAI Codex' });
    fireEvent.click(codexTab);
    expect(codexTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText(/codex plugin marketplace add/i)).toBeInTheDocument();
  });

  it('toggles between dark and light themes on documentElement', () => {
    document.documentElement.dataset.theme = 'dark';
    render(<App meta={TEST_META} />);
    const toggle = screen.getByRole('button', { name: /toggle color theme/i });
    fireEvent.click(toggle);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('resolves version from VITE_PLUGIN_VERSION env override first', () => {
    const resolved = resolveVersionMeta(process.cwd(), {
      VITE_PLUGIN_NAME: 'override-plugin',
      VITE_PLUGIN_VERSION: '2.3.4',
      VITE_GIT_SHA: 'deadbeef1234',
      VITE_BUILD_DATE: '2026-12-10T12:00:00Z',
    });
    expect(resolved.name).toBe('override-plugin');
    expect(resolved.version).toBe('2.3.4');
    expect(resolved.tag).toBe('v2.3.4');
    expect(resolved.commit).toBe('deadbee');
    expect(resolved.source).toBe('env');
  });
});
