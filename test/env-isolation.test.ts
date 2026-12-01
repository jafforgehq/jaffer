import { describe, expect, it } from 'vitest';
import { SESSION_VARS } from './helpers/own-env';

describe('the test run is not part of the Jaffer terminal it may be started from', () => {
  it('sees none of that terminal’s variables (JAFFER_HOME would be the real ~/.jaffer)', () => {
    expect(SESSION_VARS.filter((k) => process.env[k] !== undefined)).toEqual([]);
  });
});
