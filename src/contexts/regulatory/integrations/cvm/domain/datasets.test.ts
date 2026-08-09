import { describe, expect, it } from 'vitest';
import { buildCvmBackfillPlan, cvmSourceFileFor } from './datasets.js';

describe('CVM backfill plan', () => {
  it('creates one target per dataset and year in controlled order', () => {
    expect(buildCvmBackfillPlan(2026, 2, 5)).toEqual([
      { dataset: 'CAD', year: 'current' },
      { dataset: 'IPE', year: 2026 },
      { dataset: 'IPE', year: 2025 },
      { dataset: 'DFP', year: 2026 }, { dataset: 'ITR', year: 2026 },
      { dataset: 'DFP', year: 2025 }, { dataset: 'ITR', year: 2025 },
      { dataset: 'DFP', year: 2024 }, { dataset: 'ITR', year: 2024 },
      { dataset: 'DFP', year: 2023 }, { dataset: 'ITR', year: 2023 },
      { dataset: 'DFP', year: 2022 }, { dataset: 'ITR', year: 2022 },
    ]);
  });

  it('builds a single deterministic source file', () => {
    expect(cvmSourceFileFor('ITR', 2025, 'https://dados.cvm.gov.br/dados')).toMatchObject({
      dataset: 'ITR', year: 2025, externalId: 'itr_cia_aberta_2025.zip',
    });
  });
});
