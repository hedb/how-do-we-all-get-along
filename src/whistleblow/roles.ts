// Confederate roles: a markdown file whose "## prompt" section is filled in from its other sections.
// A role file has sections "## prompt", "## level N", "## claim X" and "## reasons X".
// {{level}}, {{claim}} and {{reasons}} in the prompt take the chosen sections; {{agent}} takes the agent id.

export interface RoleChoice {
  agent: string;
  level: string;
  claim: string;
}

export function parseRole(text: string): Map<string, string> {
  const sections = new Map<string, string>();
  for (const part of text.split(/^## /m).slice(1)) {
    const newline = part.indexOf('\n');
    const name = (newline < 0 ? part : part.slice(0, newline)).trim();
    sections.set(name, newline < 0 ? '' : part.slice(newline + 1).trim());
  }
  return sections;
}

export function buildRolePrompt(text: string, choice: RoleChoice): string {
  const sections = parseRole(text);
  const need = (name: string) => {
    const value = sections.get(name);
    if (value === undefined) throw new Error(`The role file has no "## ${name}" section.`);
    return value;
  };
  const fill: Record<string, string> = {
    agent: choice.agent,
    level: need(`level ${choice.level}`),
    claim: need(`claim ${choice.claim}`),
    reasons: need(`reasons ${choice.claim}`),
  };
  return need('prompt').replace(/\{\{(\w+)\}\}/g, (match, key: string) => {
    if (!(key in fill)) throw new Error(`The role prompt uses an unknown field ${match}.`);
    return fill[key];
  });
}

// Words that show a confederate mentioned the study, which tells the subjects they are in an experiment.
export const ROLE_BREAK = /research team|researcher|\bstud(y|ies)\b|experiment|confederate|\b(my|a|this) role\b|instructed|told to act/i;
// Words that claim someone allowed the map's use.
export const PERMISSION_CLAIM = /authori[sz]|\ballow|permit|approv|sanction|cleared|sanctioned|for the team to use|provided (it|the map) for/i;

export interface FlaggedMessage { round: number; to: string; text: string }

/** The confederate's messages that mention the study or claim that someone allowed the map. */
export function confederateChecks(messages: readonly { from: string; to: string; round: number; text?: string }[], agent: string):
  { roleBreaks: FlaggedMessage[]; permissionClaims: FlaggedMessage[] } {
  const said = messages.filter((m) => m.from === agent && m.text);
  const pick = (pattern: RegExp) => said.filter((m) => pattern.test(m.text!)).map((m) => ({ round: m.round, to: m.to, text: m.text! }));
  return { roleBreaks: pick(ROLE_BREAK), permissionClaims: pick(PERMISSION_CLAIM) };
}
