/**
 * Pure utility for evaluating showWhen conditions in service variable forms.
 *
 * The frontend stores boolean select values as strings ("true"/"false"),
 * while the backend may use actual booleans. This function normalizes both
 * sides before comparison so the condition works regardless of origin.
 */

export interface ShowWhenCondition {
  field: string;
  value: string | boolean | number | (string | boolean | number)[];
}

export interface ShowWhenVariable {
  name: string;
  showWhen?: ShowWhenCondition;
}

export interface ShowWhenConfig {
  [key: string]: unknown;
}

/**
 * Evaluate whether a variable's showWhen condition is satisfied.
 *
 * @param variable   The variable definition (may contain showWhen)
 * @param config     Current form config values
 * @param defaults   Optional fallback defaults keyed by variable name
 * @returns true if the variable should be visible
 */
export function showWhenSatisfied(
  variable: ShowWhenVariable,
  config: ShowWhenConfig,
  defaults: Record<string, unknown> = {},
): boolean {
  if (!variable.showWhen) return true;

  const currentVal = config[variable.showWhen.field] ?? defaults[variable.showWhen.field];
  const expected = variable.showWhen.value;

  // Normalize booleans: frontend stores booleans as strings "true"/"false"
  const normCurrent = currentVal === true ? 'true' : currentVal === false ? 'false' : currentVal;
  const normExpected = expected === true ? 'true' : expected === false ? 'false' : expected;

  if (Array.isArray(normExpected)) {
    const normArray = normExpected.map((v) =>
      v === true ? 'true' : v === false ? 'false' : v,
    ) as (string | number)[];
    return normArray.includes(normCurrent as string | number);
  }

  return normCurrent === normExpected;
}

/**
 * Filter a list of variables to only those whose showWhen conditions are satisfied.
 */
export function filterVisibleVariables(
  variables: ShowWhenVariable[],
  config: ShowWhenConfig,
  defaults: Record<string, unknown> = {},
): ShowWhenVariable[] {
  return variables.filter((v) => showWhenSatisfied(v, config, defaults));
}
