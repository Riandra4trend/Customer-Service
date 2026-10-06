import { screen, within } from '@testing-library/react';
import { useState } from 'react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../../test/render';
import { useSetNavBadge, type NavBadgeValue } from './navBadges';
import { useStaffShellLayout } from './shellLayout';
import { StaffShell } from './StaffShell';

function QueuePage({ value }: { value: NavBadgeValue }) {
  useSetNavBadge('crm', value);
  return <p>queue</p>;
}

function OtherSource() {
  useSetNavBadge('crm', { count: 4, label: '4 customers waiting' });
  return null;
}

function Harness() {
  const [page, setPage] = useState(true);
  return (
    <StaffShell>
      <OtherSource />
      {page ? <QueuePage value={7} /> : null}
      <button type="button" onClick={() => setPage(false)}>
        leave queue
      </button>
    </StaffShell>
  );
}

function FillPage() {
  useStaffShellLayout('fill');
  return <p>workspace</p>;
}

describe('StaffShell nav badges', () => {
  it('keeps one value per source: unmounting one source leaves the others', async () => {
    renderWithProviders(<Harness />, { user: 'SUPERVISOR', route: '/crm' });
    const nav = screen.getAllByRole('navigation', { name: 'Main navigation' })[0];
    // The most recently set source wins (the page mounted after the other source).
    expect(within(nav).getByText('7 waiting')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'leave queue' }));
    expect(within(nav).queryByText('7 waiting')).not.toBeInTheDocument();
    expect(within(nav).getByText('4 customers waiting')).toBeInTheDocument();
  });
});

describe('StaffShell layout', () => {
  it('switches the content area to the fill layout while a page asks for it', () => {
    const { rerender } = renderWithProviders(
      <StaffShell>
        <FillPage />
      </StaffShell>,
      { user: 'CUSTOMER_SERVICE_AGENT', route: '/crm' },
    );
    expect(screen.getByRole('main')).toHaveClass('mainFill');
    rerender(
      <StaffShell>
        <p>list</p>
      </StaffShell>,
    );
    expect(screen.getByRole('main')).not.toHaveClass('mainFill');
  });
});
