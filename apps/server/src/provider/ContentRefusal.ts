// Factory matches the same text to leave a provider healthy after a refusal. Codex spells the code `cyberPolicy`.
const REFUSAL =
  /(?:flagged for (?:possible|potential)|cybersecurity risk|content[ _-]?(?:policy|filter|refusal)|cyber_?policy|safety refusal)/iu;

export const isContentRefusal = (...texts: ReadonlyArray<string | null | undefined>) =>
  texts.some((text) => !!text && REFUSAL.test(text));
