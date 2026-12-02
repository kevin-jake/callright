import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/prisma', () => ({ prisma: {} }));
vi.mock('../config', () => ({ config: { phone: { countryCode: '63' } } }));

import { pickSurvivor } from './merge-duplicate-contacts';

function contact(overrides: Partial<Parameters<typeof pickSurvivor>[0][number]>) {
  return {
    id: 'c1',
    orgId: 'default',
    name: 'Unknown Customer',
    phone: '+639760255475',
    category: 'customer',
    starred: false,
    doNotCall: false,
    notes: null,
    createdAt: new Date('2026-12-01T00:00:00Z'),
    ...overrides,
  };
}

describe('pickSurvivor', () => {
  it('keeps the row with a real name over a placeholder', () => {
    const survivor = pickSurvivor([
      contact({ id: 'placeholder', createdAt: new Date('2026-11-01T00:00:00Z') }),
      contact({ id: 'named', name: 'Kristine Casala' }),
    ]);

    expect(survivor.id).toBe('named');
  });

  it('treats a name that is only the number as a placeholder', () => {
    const survivor = pickSurvivor([
      contact({ id: 'number-named', name: '09760255475', createdAt: new Date('2026-11-01T00:00:00Z') }),
      contact({ id: 'named', name: 'Mang Ramon' }),
    ]);

    expect(survivor.id).toBe('named');
  });

  it('keeps the oldest when both have real names, so the familiar record survives', () => {
    const survivor = pickSurvivor([
      contact({ id: 'newer', name: 'Cerise from BDO Bank' }),
      contact({ id: 'older', name: 'Kristine Casala', createdAt: new Date('2026-11-29T00:00:00Z') }),
    ]);

    expect(survivor.id).toBe('older');
  });
});
