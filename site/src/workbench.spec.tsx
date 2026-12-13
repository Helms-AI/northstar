import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { App } from './App';

const TEST_META = {
  name: 'northstar',
  version: '0.1.0',
  tag: 'v0.1.0',
  commit: 'abc1234',
  builtAt: '2026-12-11T01:30:00Z',
  marketplace: 'Helms-AI/marketplace',
  source: 'plugin.json',
};

describe('Northstar Atomic Design Workbench', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/');
  });

  it('renders the interactive browser-native SVG DAG and toggles human_pin with Memento undo', () => {
    render(<App meta={TEST_META} />);
    expect(screen.getByRole('img', { name: /Interactive Northstar Roadmap Dependency Graph/i })).toBeInTheDocument();

    const pinButton = screen.getByRole('button', { name: /Pin human_pin/i });
    fireEvent.click(pinButton);
    expect(screen.getByRole('button', { name: /Unpin human_pin/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Undo \(Memento\)/i })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Undo \(Memento\)/i }));
    expect(screen.getByRole('button', { name: /Pin human_pin/i })).toBeInTheDocument();
  });

  it('routes simulated GitHub Webhooks through the EIP Content-Based Router in the browser', async () => {
    render(<App meta={TEST_META} />);
    fireEvent.click(screen.getByRole('button', { name: /Wiki Trajectory Edited/i }));

    await waitFor(() => {
      expect(screen.getByText('wiki-trajectory-updated')).toBeInTheDocument();
    });
    expect(screen.getByText('tri-agent-swarm')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Bot Echo \(Anti-Loop Filter\)/i }));
    await waitFor(() => {
      expect(screen.getByText('bot-loop-filtered')).toBeInTheDocument();
    });
  });
});
