export function repeatedOption(arguments_: readonly string[], name: string): string[] {
  const values: string[] = [];
  for (let index = 0; index < arguments_.length; index += 1) {
    if (arguments_[index] !== name) continue;
    const value = arguments_[index + 1];
    if (!value || value.startsWith("--")) throw new Error(`${name} requires a value`);
    values.push(value);
    index += 1;
  }
  return values;
}

export function splitConsumerArguments(
  arguments_: readonly string[],
  missingCommandMessage: string,
): { command: readonly string[]; options: readonly string[] } {
  const separator = arguments_.indexOf("--");
  if (separator < 0 || !arguments_[separator + 1]) {
    throw new Error(missingCommandMessage);
  }
  return {
    command: arguments_.slice(separator + 1),
    options: arguments_.slice(0, separator),
  };
}
