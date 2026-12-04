import { describe, expect, it } from 'vitest';
import {
  advancedFilterConfig,
  advancedFilterLabels,
  chipTypeFor,
  coreFilters,
  dynamicFilterNames,
  emptyFilterState,
  filterGroups,
} from '../components/filters/filterConfig';
import { filterNames, advancedFilterNames } from '../lib/inventoryFilters';

describe('filterConfig', () => {
  it('has a label and a config entry for every non-search filter', () => {
    const nonSearch = filterNames.filter((n) => n !== 'q');
    for (const name of nonSearch) {
      expect(advancedFilterConfig[name], `config for ${name}`).toBeDefined();
      expect(advancedFilterLabels[name], `label for ${name}`).toBeTruthy();
    }
  });

  it('offers ip_role as a multi-select of the three roles', () => {
    expect(advancedFilterConfig.ip_role).toEqual({
      kind: 'multiSelect',
      options: ['private', 'public', 'backup'],
    });
    expect(advancedFilterLabels.ip_role).toBe('IP Role');
  });

  it('places every non-search filter in exactly one drawer group', () => {
    const grouped = filterGroups.flatMap((g) => g.filters);
    const nonSearch = filterNames.filter((n) => n !== 'q');
    expect([...grouped].sort()).toEqual([...nonSearch].sort());
    expect(new Set(grouped).size).toBe(grouped.length);
  });

  it('lists the three core filters and they are multiSelect enums', () => {
    expect([...coreFilters]).toEqual(['status', 'platform', 'criticality']);
    for (const name of coreFilters) {
      const config = advancedFilterConfig[name];
      expect(config.kind).toBe('multiSelect');
    }
  });

  it('marks exactly the fleet-derived facets as dynamic', () => {
    const dynamic = advancedFilterNames.filter(
      (n) => advancedFilterConfig[n].kind === 'dynamicMultiSelect',
    );
    expect([...dynamic].sort()).toEqual([
      'application',
      'cluster',
      'node',
      'os_distribution',
      'owner',
      'tag',
    ]);
    expect([...dynamicFilterNames].sort()).toEqual([...dynamic].sort());
  });

  it('gives every filter name an empty array in the empty state', () => {
    for (const name of filterNames) {
      expect(emptyFilterState[name]).toEqual([]);
    }
  });

  it('maps filters to semantic chip colours', () => {
    expect(chipTypeFor('environment')).toBe('environment');
    expect(chipTypeFor('os_family')).toBe('os_family');
    expect(chipTypeFor('os_distribution')).toBe('os_family');
    expect(chipTypeFor('health')).toBe('status');
    expect(chipTypeFor('owner')).toBe('status');
  });

  it('configures os_distribution as a dynamic facet in Ownership & Environment', () => {
    expect(advancedFilterLabels.os_distribution).toBe('OS distribution');
    expect(advancedFilterConfig.os_distribution).toEqual({ kind: 'dynamicMultiSelect' });
    const ownershipGroup = filterGroups.find((g) => g.label === 'Ownership & Environment');
    expect(ownershipGroup?.filters).toContain('os_distribution');
  });

  it('includes undefined as a selectable os_family option labelled Undefined', () => {
    const cfg = advancedFilterConfig.os_family;
    expect(cfg.kind).toBe('multiSelect');
    if (cfg.kind === 'multiSelect') {
      expect(cfg.options).toContain('undefined');
      expect(cfg.labels?.['undefined']).toBe('Undefined');
    }
  });
});
